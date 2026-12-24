from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..clients.embeddings import ModelServiceError, model_client
from ..clients.llm import llm_client
from ..clients.vector_store import VectorStoreError, vector_store
from ..config import settings
from ..core.fusion import (
    HybridHit,
    ParentCandidate,
    QueryVariantResult,
    weighted_parent_rrf,
)
from ..core.prompts import QUERY_PLANNER_SYSTEM, QUERY_PLANNER_USER
from ..core.text import clean_space, normalize_question
from ..models import Document, ParentChunk, Tag


class RetrievalError(RuntimeError):
    pass


@dataclass
class QueryVariant:
    label: str
    text: str
    kind: str
    weight: float


@dataclass
class RetrievalOutcome:
    sources: list[dict] = field(default_factory=list)
    variants: list[dict] = field(default_factory=list)
    trace: dict = field(default_factory=dict)
    rerank_applied: bool = False


def _ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 1)


async def resolve_allowed_docs(
    session: AsyncSession,
    kb_id: str,
    tag_ids: list[str],
) -> list[str] | None:
    if not tag_ids:
        return None
    valid_tags = (
        await session.execute(
            select(Tag.id).where(Tag.kb_id == kb_id, Tag.id.in_(tag_ids))
        )
    ).scalars().all()
    if not valid_tags:
        return []
    rows = (
        await session.execute(
            select(Document.id)
            .join(Document.tags)
            .where(
                Document.kb_id == kb_id,
                Document.status == "ready",
                Tag.id.in_(valid_tags),
            )
            .distinct()
        )
    ).scalars().all()
    doc_ids = list(dict.fromkeys(rows))
    if len(doc_ids) > settings.max_tag_filter_docs:
        raise RetrievalError(
            f"当前标签命中 {len(doc_ids)} 篇文档，超过安全上限 "
            f"{settings.max_tag_filter_docs}；请增加标签缩小范围。"
        )
    return doc_ids


class QueryPlanner:
    async def plan(self, query: str) -> tuple[list[QueryVariant], dict]:
        original = QueryVariant(
            label="原始问题",
            text=query,
            kind="original",
            weight=settings.original_query_weight,
        )
        variants: list[QueryVariant] = [original]
        meta = {"used": False, "hypothetical": 0, "sub_queries": 0}
        if not settings.query_rewrite_enabled or not llm_client.configured:
            return variants, meta

        started = time.perf_counter()
        data = await llm_client.complete_json(
            QUERY_PLANNER_SYSTEM,
            QUERY_PLANNER_USER.format(query=query),
        )
        meta["llm_ms"] = _ms(started)
        if not data:
            return variants, meta

        seen = {normalize_question(query)}
        hypothetical = data.get("hypothetical_questions") or []
        if isinstance(hypothetical, str):
            hypothetical = [hypothetical]
        for item in hypothetical[:2]:
            text = clean_space(str(item))[:300]
            normalized = normalize_question(text)
            if len(text) < 3 or normalized in seen:
                continue
            seen.add(normalized)
            variants.append(
                QueryVariant(
                    label="假设性问题",
                    text=text,
                    kind="hypothetical",
                    weight=settings.hypothetical_question_weight,
                )
            )
            meta["hypothetical"] += 1

        sub_queries = data.get("sub_queries") or []
        if isinstance(sub_queries, str):
            sub_queries = [sub_queries]
        for item in sub_queries[:3]:
            text = clean_space(str(item))[:300]
            normalized = normalize_question(text)
            if len(text) < 3 or normalized in seen:
                continue
            seen.add(normalized)
            variants.append(
                QueryVariant(
                    label="子查询",
                    text=text,
                    kind="sub_query",
                    weight=settings.sub_query_weight,
                )
            )
            meta["sub_queries"] += 1

        meta["used"] = meta["hypothetical"] + meta["sub_queries"] > 0
        return variants[: settings.query_variant_limit], meta


planner = QueryPlanner()


class RetrievalService:
    async def retrieve(
        self,
        session: AsyncSession,
        *,
        kb_id: str,
        query: str,
        tag_ids: list[str] | None = None,
        include_debug: bool = True,
    ) -> RetrievalOutcome:
        started_all = time.perf_counter()
        timings: dict[str, float] = {}
        tag_ids = list(tag_ids or [])

        resolve_started = time.perf_counter()
        allowed_docs, plan_result = await asyncio.gather(
            resolve_allowed_docs(session, kb_id, tag_ids),
            planner.plan(query),
        )
        variants, planner_meta = plan_result
        timings["tag_resolve_ms"] = _ms(resolve_started)
        timings["query_plan_ms"] = planner_meta.get("llm_ms", 0.0)

        if allowed_docs == []:
            return RetrievalOutcome(
                variants=[self._variant_payload(variant) for variant in variants],
                trace={
                    "queries": [self._variant_payload(v) for v in variants],
                    "planner": planner_meta,
                    "tag_filter": {"tag_ids": tag_ids, "document_count": 0},
                    "fused_parent_count": 0,
                    "candidates": [],
                    "rerank_enabled": settings.rerank_enabled,
                    "rerank_threshold": settings.rerank_threshold,
                    "accepted": 0,
                    "fallback_reason": "no_documents_match_tags",
                    "timings": timings,
                },
            )

        embed_started = time.perf_counter()
        try:
            embeddings = await model_client.embed(
                [variant.text for variant in variants],
                max_length=settings.embedding_max_length,
            )
        except ModelServiceError as exc:
            raise RetrievalError(f"查询向量生成失败：{exc}") from exc
        timings["embed_ms"] = _ms(embed_started)

        search_started = time.perf_counter()
        semaphore = asyncio.Semaphore(4)
        errors: list[str] = []

        async def search_one(
            variant: QueryVariant, dense: list[float], sparse: dict[int, float]
        ) -> QueryVariantResult | None:
            async with semaphore:
                try:
                    raw_hits = await vector_store.hybrid_search(
                        dense=dense,
                        sparse=sparse,
                        kb_id=kb_id,
                        doc_ids=allowed_docs,
                        limit=settings.milvus_candidate_limit,
                    )
                except VectorStoreError as exc:
                    errors.append(str(exc))
                    return None
            hits = [
                HybridHit(
                    child_id=hit.child_id,
                    parent_id=hit.parent_id,
                    document_id=hit.doc_id,
                    rank=hit.rank,
                    score=hit.score,
                )
                for hit in raw_hits
            ]
            return QueryVariantResult(
                label=variant.label + " · " + _short_variant(variant),
                weight=variant.weight,
                hits=hits,
            )

        group_results = await asyncio.gather(
            *(
                search_one(variant, embeddings.dense[index], embeddings.sparse[index])
                for index, variant in enumerate(variants)
            )
        )
        groups = [group for group in group_results if group is not None]
        timings["search_ms"] = _ms(search_started)
        if not groups and errors:
            raise RetrievalError(f"Milvus 检索失败：{errors[0][:400]}")
        if errors:
            logging.getLogger(__name__).warning(
                "Some query variants failed: %s", errors[0]
            )

        fusion_started = time.perf_counter()
        parents = weighted_parent_rrf(
            groups,
            k=settings.rrf_k,
            limit=settings.parent_top_k,
        )
        timings["fusion_ms"] = _ms(fusion_started)
        if not parents:
            return RetrievalOutcome(
                variants=[self._variant_payload(v) for v in variants],
                trace={
                    "queries": [self._variant_payload(v) for v in variants],
                    "planner": planner_meta,
                    "tag_filter": {
                        "tag_ids": tag_ids,
                        "document_count": len(allowed_docs) if allowed_docs else None,
                    },
                    "fused_parent_count": 0,
                    "candidates": [],
                    "rerank_enabled": settings.rerank_enabled,
                    "rerank_threshold": settings.rerank_threshold,
                    "accepted": 0,
                    "fallback_reason": "no_vector_hits",
                    "timings": timings,
                },
            )

        hydrate_started = time.perf_counter()
        parent_map = await self._hydrate_parents(session, kb_id, parents)
        timings["hydrate_ms"] = _ms(hydrate_started)

        ordered: list[tuple[ParentCandidate, dict]] = []
        for candidate in parents:
            payload = parent_map.get(candidate.parent_id)
            if payload:
                ordered.append((candidate, payload))

        rerank_started = time.perf_counter()
        rerank_scores: list[float] = []
        rerank_applied = False
        fallback_reason = ""
        if ordered and settings.rerank_enabled:
            try:
                rerank_scores = await model_client.rerank(
                    query,
                    [
                        (
                            (payload["heading_path"] + "\n\n" + payload["content"])[
                                : settings.rerank_max_chars
                            ]
                        )
                        for _, payload in ordered
                    ],
                )
                rerank_applied = True
            except Exception as exc:
                fallback_reason = f"reranker_unavailable: {str(exc)[:180]}"
                logging.getLogger(__name__).warning(fallback_reason)
        elif not settings.rerank_enabled:
            fallback_reason = "reranker_disabled"
        timings["rerank_ms"] = _ms(rerank_started)

        scored: list[dict] = []
        for index, (candidate, payload) in enumerate(ordered):
            score = rerank_scores[index] if rerank_applied else 0.0
            accepted = (score >= settings.rerank_threshold) if rerank_applied else True
            scored.append(
                {
                    "index": index,
                    "candidate": candidate,
                    "payload": payload,
                    "rerank_score": score,
                    "accepted": accepted,
                }
            )
        if rerank_applied:
            scored.sort(key=lambda item: item["rerank_score"], reverse=True)
            selected = [
                item for item in scored if item["accepted"]
            ][: settings.rerank_top_n]
        else:
            selected = scored[: settings.rerank_top_n]

        sources: list[dict] = []
        for rank, item in enumerate(selected, start=1):
            candidate: ParentCandidate = item["candidate"]
            payload = item["payload"]
            sources.append(
                {
                    "chunk_id": candidate.best_child_id or candidate.parent_id,
                    "parent_id": candidate.parent_id,
                    "document_id": payload["document_id"],
                    "document_title": payload["document_title"],
                    "heading_path": payload["heading_path"],
                    "content": payload["content"],
                    "score": round(float(item["rerank_score"]), 6),
                    "rrf_score": round(candidate.rrf_score, 8),
                    "query_variant": candidate.best_variant,
                    "rank": rank,
                }
            )

        debug_candidates = []
        if include_debug:
            # Use a rerank-sorted view, while surfacing the RRF rank too.
            for position, item in enumerate(scored[: settings.parent_top_k], start=1):
                candidate = item["candidate"]
                payload = item["payload"]
                debug_candidates.append(
                    {
                        "rank": position,
                        "parent_id": candidate.parent_id,
                        "document_title": payload["document_title"],
                        "heading_path": payload["heading_path"],
                        "preview": clean_space(payload["content"])[:220],
                        "rrf_score": round(candidate.rrf_score, 8),
                        "best_variant": candidate.best_variant,
                        "variants": candidate.variants,
                        "rerank_score": (
                            round(float(item["rerank_score"]), 6)
                            if rerank_applied
                            else None
                        ),
                        "accepted": bool(item["accepted"]),
                    }
                )

        timings["total_ms"] = _ms(started_all)
        trace = {
            "queries": [self._variant_payload(variant) for variant in variants],
            "planner": planner_meta,
            "tag_filter": {
                "tag_ids": tag_ids,
                "document_count": len(allowed_docs) if allowed_docs else None,
            },
            "vector_hits": sum(len(group.hits) for group in groups),
            "fused_parent_count": len(parents),
            "candidates": debug_candidates,
            "rerank_enabled": settings.rerank_enabled,
            "rerank_applied": rerank_applied,
            "rerank_threshold": settings.rerank_threshold,
            "accepted": len(selected),
            "fallback_reason": fallback_reason,
            "weights": {
                "original": settings.original_query_weight,
                "hypothetical": settings.hypothetical_question_weight,
                "sub_query": settings.sub_query_weight,
                "rrf_k": settings.rrf_k,
            },
            "timings": timings,
        }
        return RetrievalOutcome(
            sources=sources,
            variants=[self._variant_payload(v) for v in variants],
            trace=trace,
            rerank_applied=rerank_applied,
        )

    async def _hydrate_parents(
        self,
        session: AsyncSession,
        kb_id: str,
        candidates: list[ParentCandidate],
    ) -> dict[str, dict]:
        ids = [candidate.parent_id for candidate in candidates]
        if not ids:
            return {}
        rows = (
            await session.execute(
                select(ParentChunk, Document.title)
                .join(Document, ParentChunk.document_id == Document.id)
                .where(
                    ParentChunk.id.in_(ids),
                    ParentChunk.kb_id == kb_id,
                    Document.status == "ready",
                )
            )
        ).all()
        return {
            parent.id: {
                "parent_id": parent.id,
                "document_id": parent.document_id,
                "document_title": title,
                "heading_path": parent.heading_path,
                "content": parent.content,
            }
            for parent, title in rows
        }

    @staticmethod
    def _variant_payload(variant: QueryVariant) -> dict:
        return {
            "label": variant.label,
            "text": variant.text,
            "kind": variant.kind,
            "weight": variant.weight,
        }


def _short_variant(variant: QueryVariant) -> str:
    return clean_space(variant.text)[:34]


retrieval_service = RetrievalService()
