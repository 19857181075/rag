from __future__ import annotations

import json

import pytest
from app.core.bm25 import BM25Document, BM25Index
from app.core.text import normalize_question, tokenize
from app.services.qa_layer import (
    EXACT_PREFIX,
    QALayer,
    _CacheEntry,
)


class FakeRedis:
    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, str]] = {}

    async def hget(self, key: str, field: str) -> str | None:
        return self.hashes.get(key, {}).get(field)

    async def hset(self, key: str, field: str, value: str) -> None:
        self.hashes.setdefault(key, {})[field] = value


def build_entry(
    pairs: list[tuple[str, str, str, set[str]]],
) -> _CacheEntry:
    documents = []
    payloads: dict[str, dict] = {}
    payloads_by_id: dict[str, dict] = {}
    tags_by_id: dict[str, set[str]] = {}
    for pair_id, question, answer, tags in pairs:
        documents.append(
            BM25Document(
                id=pair_id,
                question=question,
                tokens=tokenize(question),
                tag_ids=set(tags),
            )
        )
        payload = {
            "id": pair_id,
            "question": question,
            "answer": answer,
            "tags": sorted(tags),
        }
        payloads[normalize_question(question)] = payload
        payloads_by_id[pair_id] = payload
        tags_by_id[pair_id] = set(tags)
    return _CacheEntry(
        version="test",
        index=BM25Index(documents),
        payloads=payloads,
        payloads_by_id=payloads_by_id,
        tags_by_id=tags_by_id,
    )


def attach_entry(monkeypatch: pytest.MonkeyPatch, layer: QALayer, entry: _CacheEntry) -> None:
    async def fake_ensure(session, redis, kb_id):  # noqa: ANN001, ARG001
        return entry

    async def noop_bump(self, pair_id):  # noqa: ANN001, ARG001
        return None

    layer._ensure = fake_ensure  # type: ignore[method-assign]
    monkeypatch.setattr(QALayer, "_bump_hit", noop_bump)


async def test_fuzzy_returns_the_matched_pairs_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pairs = [
        ("qa-1", "退款流程怎么申请", "7 天内可在订单页申请退款。", {"tag-refund"}),
        ("qa-2", "退款流程", "这是另一个标签下的答案，不应被返回。", {"tag-other"}),
    ]
    pairs.extend(
        (f"filler-{index}", f"无关问题 {index}", f"无关答案 {index}", {"tag-other"})
        for index in range(150)
    )
    entry = build_entry(pairs)
    layer = QALayer()
    attach_entry(monkeypatch, layer, entry)

    result = await layer.lookup(
        session=None,  # type: ignore[arg-type]
        redis=None,
        kb_id="kb-1",
        query="退款流程",
        tag_ids=["tag-refund"],
    )

    assert result.route == "fuzzy_bm25"
    assert result.qa_id == "qa-1"
    assert result.matched_question == "退款流程怎么申请"
    assert result.answer == "7 天内可在订单页申请退款。"


async def test_positive_only_softmax_reaches_high_confidence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pairs = [("qa-1", "退款申请条件", "需要提供订单号。", {"tag-refund"})]
    pairs.extend(
        (f"filler-{index}", f"无关问题 {index}", f"无关答案 {index}", set())
        for index in range(200)
    )
    entry = build_entry(pairs)
    layer = QALayer()
    attach_entry(monkeypatch, layer, entry)

    result = await layer.lookup(
        session=None,  # type: ignore[arg-type]
        redis=None,
        kb_id="kb-1",
        query="退款申请",
    )

    assert result.route == "fuzzy_bm25"
    assert result.confidence == pytest.approx(1.0)
    assert result.diagnostics["positive_count"] == 1
    assert result.diagnostics["eligible_count"] == 201


async def test_tag_filter_prevents_an_otherwise_strong_match(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    entry = build_entry(
        [("qa-1", "退款申请条件", "需要提供订单号。", {"tag-refund"})]
    )
    layer = QALayer()
    attach_entry(monkeypatch, layer, entry)

    result = await layer.lookup(
        session=None,  # type: ignore[arg-type]
        redis=None,
        kb_id="kb-1",
        query="退款申请",
        tag_ids=["tag-other"],
    )

    assert result.route == "miss"
    assert result.answer is None
    assert result.diagnostics["eligible_count"] == 0


async def test_redis_exact_hit_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    entry = build_entry([])
    layer = QALayer()
    attach_entry(monkeypatch, layer, entry)
    redis = FakeRedis()
    payload = {
        "id": "qa-9",
        "question": "如何开票",
        "answer": "在订单详情页开具。",
        "tags": ["tag-invoice"],
    }
    redis.hashes[EXACT_PREFIX + "kb-1"] = {
        normalize_question("如何开票"): json.dumps(payload, ensure_ascii=False)
    }

    result = await layer.lookup(
        session=None,  # type: ignore[arg-type]
        redis=redis,  # type: ignore[arg-type]
        kb_id="kb-1",
        query="如何 开票？",
        tag_ids=["tag-invoice"],
    )

    assert result.route == "exact"
    assert result.qa_id == "qa-9"
    assert result.confidence == 1.0


async def test_empty_qa_index_reports_no_pairs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    entry = build_entry([])
    layer = QALayer()
    attach_entry(monkeypatch, layer, entry)

    result = await layer.lookup(
        session=None,  # type: ignore[arg-type]
        redis=None,
        kb_id="kb-1",
        query="退款",
    )

    assert result.route == "miss"
    assert result.diagnostics["reason"] == "no_qa_pairs"
