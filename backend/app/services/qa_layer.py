from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass, field

from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..core.bm25 import BM25Document, BM25Index, softmax
from ..core.text import normalize_question, token_overlap, tokenize
from ..db import SessionLocal
from ..models import QAPair, utcnow

logger = logging.getLogger(__name__)

VERSION_PREFIX = "tagrag:qa:version:"
EXACT_PREFIX = "tagrag:qa:exact:"


@dataclass
class QAResult:
    route: str  # exact | fuzzy_bm25 | miss
    confidence: float = 0.0
    matched_question: str | None = None
    answer: str | None = None
    qa_id: str | None = None
    candidates: list[dict] = field(default_factory=list)
    elapsed_ms: float = 0.0
    diagnostics: dict = field(default_factory=dict)


@dataclass
class _CacheEntry:
    version: str
    index: BM25Index
    payloads: dict[str, dict]
    payloads_by_id: dict[str, dict]
    tags_by_id: dict[str, set[str]]


def _pair_payload(pair: QAPair) -> dict:
    return {
        "id": pair.id,
        "question": pair.question,
        "answer": pair.answer,
        "tags": [tag.id for tag in pair.tags],
    }


class QALayer:
    def __init__(self) -> None:
        self._local: dict[str, _CacheEntry] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        # Keep references to fire-and-forget hit-count tasks so they are not
        # garbage-collected before they run.
        self._background: set[asyncio.Task] = set()

    def _lock_for(self, kb_id: str) -> asyncio.Lock:
        lock = self._locks.get(kb_id)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[kb_id] = lock
        return lock

    async def _redis_version(self, redis: Redis | None, kb_id: str) -> str:
        if redis is None:
            return "offline"
        try:
            value = await redis.get(VERSION_PREFIX + kb_id)
            if value is None:
                await redis.set(VERSION_PREFIX + kb_id, "1", nx=True)
                value = await redis.get(VERSION_PREFIX + kb_id)
            return (value or b"1").decode() if isinstance(value, bytes) else str(value)
        except Exception:
            return "offline"

    async def _ensure(
        self,
        session: AsyncSession,
        redis: Redis | None,
        kb_id: str,
    ) -> _CacheEntry:
        version = await self._redis_version(redis, kb_id)
        cached = self._local.get(kb_id)
        if cached and cached.version == version:
            return cached
        async with self._lock_for(kb_id):
            version = await self._redis_version(redis, kb_id)
            cached = self._local.get(kb_id)
            if cached and cached.version == version:
                return cached

            rows = (
                await session.execute(
                    select(QAPair).where(
                        QAPair.kb_id == kb_id, QAPair.enabled.is_(True)
                    )
                )
            ).scalars().all()
            documents: list[BM25Document] = []
            payloads: dict[str, dict] = {}
            payloads_by_id: dict[str, dict] = {}
            tags_by_id: dict[str, set[str]] = {}
            for pair in rows:
                tag_ids = {tag.id for tag in pair.tags}
                normalized = pair.normalized_question or normalize_question(pair.question)
                payload = _pair_payload(pair)
                payloads[normalized] = payload
                payloads_by_id[pair.id] = payload
                tags_by_id[pair.id] = tag_ids
                documents.append(
                    BM25Document(
                        id=pair.id,
                        question=pair.question,
                        tokens=tokenize(pair.question),
                        tag_ids=tag_ids,
                    )
                )

            entry = _CacheEntry(
                version=version,
                index=BM25Index(documents),
                payloads=payloads,
                payloads_by_id=payloads_by_id,
                tags_by_id=tags_by_id,
            )
            self._local[kb_id] = entry

            if redis is not None:
                try:
                    key = EXACT_PREFIX + kb_id
                    async with redis.pipeline(transaction=True) as pipe:
                        pipe.delete(key)
                        if payloads:
                            pipe.hset(
                                key,
                                mapping={
                                    normalized: json.dumps(payload, ensure_ascii=False)
                                    for normalized, payload in payloads.items()
                                },
                            )
                            if settings.qa_cache_ttl_seconds > 0:
                                pipe.expire(key, settings.qa_cache_ttl_seconds)
                        await pipe.execute()
                except Exception as exc:
                    logger.warning("Failed to prepare QA exact cache: %s", exc)
            return entry

    @staticmethod
    def _tag_allowed(tags: set[str], filter_tags: set[str]) -> bool:
        if not filter_tags:
            return True
        return bool(tags & filter_tags)

    async def lookup(
        self,
        session: AsyncSession,
        redis: Redis | None,
        kb_id: str,
        query: str,
        tag_ids: list[str] | None = None,
    ) -> QAResult:
        started = time.perf_counter()
        normalized = normalize_question(query)
        filter_tags = set(tag_ids or [])
        if not normalized:
            return QAResult(route="miss", elapsed_ms=0.0)

        entry = await self._ensure(session, redis, kb_id)
        matched: dict | None = None

        if settings.qa_exact_enabled and redis is not None:
            try:
                raw = await redis.hget(EXACT_PREFIX + kb_id, normalized)
                if raw:
                    payload = json.loads(raw)
                    if self._tag_allowed(set(payload.get("tags") or []), filter_tags):
                        matched = payload
            except Exception as exc:
                logger.debug("Exact QA cache lookup failed: %s", exc)

        if matched is not None:
            await self._bump_hit(matched["id"])
            return QAResult(
                route="exact",
                confidence=1.0,
                matched_question=matched["question"],
                answer=matched["answer"],
                qa_id=matched["id"],
                elapsed_ms=(time.perf_counter() - started) * 1000,
                diagnostics={"source": "redis_exact"},
            )

        query_tokens = tokenize(query)
        eligible = [
            self._tag_allowed(entry.tags_by_id.get(doc.id, set()), filter_tags)
            for doc in entry.index.documents
        ]
        raw_scores = entry.index.scores(query_tokens, eligible)
        eligible_count = sum(eligible)
        # Normalize over positive BM25 scores only. Keeping the long tail of
        # zero-score questions in the denominator makes 0.9 unreachable as the
        # KB grows, even when the best lexical match is unambiguous.
        positive_indices = [
            index
            for index, ok in enumerate(eligible)
            if ok and raw_scores[index] > 0
        ]
        probabilities = softmax([raw_scores[index] for index in positive_indices])

        ranked: list[tuple[int, float, float, float]] = []
        for position, index in enumerate(positive_indices):
            doc = entry.index.documents[index]
            overlap = token_overlap(query_tokens, doc.tokens)
            ranked.append(
                (index, raw_scores[index], probabilities[position], overlap)
            )
        ranked.sort(key=lambda item: item[1], reverse=True)

        candidates: list[dict] = []
        for index, score, prob, overlap in ranked[: settings.qa_candidate_limit]:
            doc = entry.index.documents[index]
            candidates.append(
                {
                    "id": doc.id,
                    "question": doc.question,
                    "score": round(score, 6),
                    "softmax": round(prob, 6),
                    "token_overlap": round(overlap, 4),
                }
            )

        if ranked:
            index, score, prob, overlap = ranked[0]
            doc = entry.index.documents[index]
            diagnostics = {
                "source": "bm25_softmax",
                "softmax_scope": "positive_scores",
                "top_score": round(score, 6),
                "top_softmax": round(prob, 6),
                "token_overlap": round(overlap, 4),
                "eligible_count": eligible_count,
                "positive_count": len(ranked),
                "threshold": settings.qa_fuzzy_threshold,
                "min_overlap": settings.qa_min_token_overlap,
                "min_score": settings.qa_min_bm25_score,
                "query_tokens": query_tokens,
            }
            accepted = (
                score >= settings.qa_min_bm25_score
                and prob >= settings.qa_fuzzy_threshold
                and overlap >= settings.qa_min_token_overlap
                and doc.id in entry.tags_by_id
            )
            if accepted:
                payload = entry.payloads_by_id[doc.id]
                # Cache-aside write-back: the next identical phrasing becomes an
                # O(1) Redis hit instead of a BM25 pass.
                if redis is not None:
                    try:
                        await redis.hset(
                            EXACT_PREFIX + kb_id,
                            normalized,
                            json.dumps(payload, ensure_ascii=False),
                        )
                    except Exception:
                        pass
                await self._bump_hit(doc.id)
                return QAResult(
                    route="fuzzy_bm25",
                    confidence=prob,
                    matched_question=doc.question,
                    answer=payload["answer"],
                    qa_id=doc.id,
                    candidates=candidates,
                    elapsed_ms=(time.perf_counter() - started) * 1000,
                    diagnostics=diagnostics,
                )

        if not entry.index.documents:
            reason = "no_qa_pairs"
        elif not ranked:
            reason = "no_lexical_match"
        else:
            reason = "below_threshold"
        return QAResult(
            route="miss",
            confidence=0.0,
            candidates=candidates,
            elapsed_ms=(time.perf_counter() - started) * 1000,
            diagnostics={
                "source": "bm25_softmax",
                "softmax_scope": "positive_scores",
                "query_tokens": query_tokens,
                "reason": reason,
                "eligible_count": eligible_count,
                "positive_count": len(ranked),
                "top_overlap": round(ranked[0][3], 4) if ranked else 0.0,
                "threshold": settings.qa_fuzzy_threshold,
                "min_overlap": settings.qa_min_token_overlap,
            },
        )

    async def invalidate(self, redis: Redis | None, kb_id: str) -> None:
        self._local.pop(kb_id, None)
        if redis is None:
            return
        try:
            await redis.incr(VERSION_PREFIX + kb_id)
        except Exception as exc:
            logger.warning("Failed to bump QA version: %s", exc)

    async def _bump_hit(self, pair_id: str) -> None:
        async def _update_hit() -> None:
            try:
                async with SessionLocal() as session:
                    await session.execute(
                        update(QAPair)
                        .where(QAPair.id == pair_id)
                        .values(hit_count=QAPair.hit_count + 1, last_hit_at=utcnow())
                    )
                    await session.commit()
            except Exception as exc:  # pragma: no cover - best effort metric
                logger.debug("Failed to bump QA hit count: %s", exc)

        task = asyncio.create_task(_update_hit())
        self._background.add(task)
        task.add_done_callback(self._background.discard)


qa_layer = QALayer()
