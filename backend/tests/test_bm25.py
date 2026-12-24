from __future__ import annotations

import pytest
from app.core.bm25 import BM25Document, BM25Index, softmax


def make_index() -> BM25Index:
    return BM25Index(
        [
            BM25Document(
                id="qa-1",
                question="如何申请退款",
                tokens=["申请", "退款"],
                tag_ids={"tag-refund"},
            ),
            BM25Document(
                id="qa-2",
                question="发票怎么开具",
                tokens=["发票", "开具"],
                tag_ids={"tag-invoice"},
            ),
            BM25Document(
                id="qa-3",
                question="退款多久到账",
                tokens=["退款", "到账"],
                tag_ids={"tag-refund"},
            ),
        ]
    )


def test_softmax_normalizes_scores() -> None:
    probabilities = softmax([3.0, 1.0, 0.0])
    assert sum(probabilities) == pytest.approx(1.0)
    assert probabilities[0] > probabilities[1] > probabilities[2] > 0


def test_softmax_is_stable_for_large_scores() -> None:
    probabilities = softmax([1000.0, 999.0])
    assert sum(probabilities) == pytest.approx(1.0)
    assert probabilities[0] == pytest.approx(0.7310586, rel=1e-5)


def test_softmax_empty() -> None:
    assert softmax([]) == []


def test_bm25_ranks_the_best_lexical_match_first() -> None:
    index = make_index()
    eligible = [True, True, True]
    scores = index.scores(["申请", "退款"], eligible)

    assert scores[0] > scores[2] > 0
    assert scores[1] == 0


def test_bm25_respects_the_eligibility_mask() -> None:
    index = make_index()
    eligible = [False, False, True]
    scores = index.scores(["申请", "退款"], eligible)

    assert scores[0] == 0
    assert scores[1] == 0
    assert scores[2] > 0


def test_bm25_returns_zeros_without_query_tokens() -> None:
    index = make_index()
    assert index.scores([], [True, True, True]) == [0.0, 0.0, 0.0]
