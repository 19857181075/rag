from __future__ import annotations

import pytest
from app.core.fusion import (
    HybridHit,
    QueryVariantResult,
    build_context,
    weighted_parent_rrf,
)


def hit(child: str, parent: str, rank: int, doc: str = "doc-1") -> HybridHit:
    return HybridHit(
        child_id=child,
        parent_id=parent,
        document_id=doc,
        rank=rank,
        score=1.0,
    )


def test_parent_dedupe_happens_inside_a_variant() -> None:
    group = QueryVariantResult(
        label="原始问题",
        weight=1.0,
        hits=[hit("c1", "p1", 1), hit("c2", "p1", 2), hit("c3", "p2", 3)],
    )

    fused = weighted_parent_rrf([group], k=60, limit=30)

    assert [candidate.parent_id for candidate in fused] == ["p1", "p2"]
    assert fused[0].rrf_score == pytest.approx(1 / 61)
    assert fused[1].rrf_score == pytest.approx(1 / 63)
    assert fused[0].best_child_id == "c1"
    assert fused[0].variants == ["原始问题"]


def test_variant_weights_and_best_rank_are_applied() -> None:
    original = QueryVariantResult(
        label="原始问题",
        weight=1.0,
        hits=[hit("c1", "p1", 2)],
    )
    hypothetical = QueryVariantResult(
        label="假设性问题",
        weight=0.5,
        hits=[hit("c2", "p1", 1), hit("c3", "p2", 2)],
    )

    fused = weighted_parent_rrf([original, hypothetical], k=60, limit=30)
    by_id = {candidate.parent_id: candidate for candidate in fused}

    assert by_id["p1"].rrf_score == pytest.approx(1 / 62 + 0.5 / 61)
    assert by_id["p1"].best_rank == 1
    assert by_id["p1"].best_child_id == "c2"
    assert by_id["p1"].variants == ["原始问题", "假设性问题"]
    assert by_id["p2"].rrf_score == pytest.approx(0.5 / 62)


def test_rrf_limit_is_applied() -> None:
    group = QueryVariantResult(
        label="原始问题",
        weight=1.0,
        hits=[hit(f"c{rank}", f"p{rank}", rank) for rank in range(1, 8)],
    )
    assert len(weighted_parent_rrf([group], k=60, limit=3)) == 3


def test_build_context_keeps_a_hard_character_budget() -> None:
    sources = [
        {
            "document_title": "产品手册",
            "heading_path": "售后 > 退款",
            "content": "退款说明" * 200,
        }
    ]

    context, citations = build_context(sources, max_chars=500)

    assert len(context) <= 500
    assert context.endswith("…")
    assert len(citations) == 1
    assert citations[0]["index"] == 1


def test_build_context_adds_contiguous_citation_numbers() -> None:
    sources = [
        {
            "document_title": "文档 A",
            "heading_path": "第一节",
            "content": "内容一" * 30,
        },
        {
            "document_title": "文档 B",
            "heading_path": "第二节",
            "content": "内容二" * 30,
        },
    ]

    context, citations = build_context(sources, max_chars=2000)

    assert [citation["index"] for citation in citations] == [1, 2]
    assert "[1]" in context and "[2]" in context
    assert len(context) <= 2000


def test_build_context_skips_empty_sources() -> None:
    context, citations = build_context(
        [
            {"document_title": "空", "heading_path": "", "content": "   "},
            {"document_title": "有效", "heading_path": "", "content": "正文"},
        ],
        max_chars=500,
    )

    assert len(citations) == 1
    assert citations[0]["index"] == 1
    assert "有效" in context


def test_build_context_empty_sources() -> None:
    context, citations = build_context([])
    assert context == ""
    assert citations == []
