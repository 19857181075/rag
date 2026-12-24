from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class HybridHit:
    child_id: str
    parent_id: str
    document_id: str
    # Milvus already fused dense + sparse with RRF; this is the outer rank.
    rank: int
    score: float


@dataclass
class QueryVariantResult:
    label: str
    weight: float
    hits: list[HybridHit]


@dataclass
class ParentCandidate:
    parent_id: str
    document_id: str
    rrf_score: float = 0.0
    best_child_id: str = ""
    best_variant: str = ""
    best_rank: int = 10**9
    variants: list[str] = field(default_factory=list)


def weighted_parent_rrf(
    groups: list[QueryVariantResult],
    *,
    k: int = 60,
    limit: int = 30,
) -> list[ParentCandidate]:
    """Fuse query-variant rankings at the parent level.

    Each variant contributes weight / (k + rank). Children pointing at the same
    parent are de-duplicated *inside* a variant (best child wins) before the
    outer RRF, so a long section cannot dominate simply because it produced
    many matching children.
    """

    candidates: dict[str, ParentCandidate] = {}
    for group in groups:
        seen_parents: set[str] = set()
        for hit in group.hits:
            if not hit.parent_id or hit.parent_id in seen_parents:
                continue
            seen_parents.add(hit.parent_id)
            candidate = candidates.get(hit.parent_id)
            if candidate is None:
                candidate = ParentCandidate(
                    parent_id=hit.parent_id,
                    document_id=hit.document_id,
                )
                candidates[hit.parent_id] = candidate
            # Rank is 1-based within the variant. Use the best occurrence.
            if hit.rank < candidate.best_rank:
                candidate.best_rank = hit.rank
                candidate.best_child_id = hit.child_id
                candidate.best_variant = group.label
            candidate.rrf_score += group.weight / (k + max(hit.rank, 1))
            candidate.variants.append(group.label)

    for candidate in candidates.values():
        candidate.variants = list(dict.fromkeys(candidate.variants))

    return sorted(
        candidates.values(),
        key=lambda item: (item.rrf_score, -item.best_rank),
        reverse=True,
    )[:limit]


def build_context(
    sources: list[dict],
    *,
    max_chars: int = 14000,
    snippet_chars: int = 1000,
) -> tuple[str, list[dict]]:
    """Format selected parents into an LLM context within a hard character budget."""
    separator = "\n\n---\n\n"
    blocks: list[str] = []
    citations: list[dict] = []
    used = 0
    for source in sources:
        content = (source.get("content") or "").strip()
        if not content:
            continue
        index = len(citations) + 1
        header = (
            f"[{index}] 文档：{source.get('document_title', '未知文档')}"
            f"\n章节：{source.get('heading_path') or '正文'}"
        )
        block = f"{header}\n{content}"
        separator_len = len(separator) if blocks else 0
        available = max_chars - used - separator_len
        if len(block) > available:
            if available < 220:
                break
            block = block[: available - 1].rstrip() + "…"
        blocks.append(block)
        used += len(block) + separator_len
        citation = dict(source)
        citation["index"] = index
        citation["content"] = content[:snippet_chars] + ("…" if len(content) > snippet_chars else "")
        citations.append(citation)
    return separator.join(blocks), citations
