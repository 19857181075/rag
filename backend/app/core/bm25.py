from __future__ import annotations

import math
from dataclasses import dataclass, field


@dataclass
class BM25Document:
    id: str
    question: str
    tokens: list[str]
    tag_ids: set[str] = field(default_factory=set)
    answer: str = ""


class BM25Index:
    """Small, dependency-free BM25 implementation tuned for short QA questions."""

    def __init__(self, documents: list[BM25Document], k1: float = 1.5, b: float = 0.75):
        self.documents = documents
        self.k1 = k1
        self.b = b
        self.doc_tokens = [doc.tokens for doc in documents]
        self.doc_len = [len(tokens) for tokens in self.doc_tokens]
        self.avgdl = (sum(self.doc_len) / len(self.doc_len)) if self.doc_len else 0.0
        self.n_docs = len(documents)
        df: dict[str, int] = {}
        for tokens in self.doc_tokens:
            for token in set(tokens):
                df[token] = df.get(token, 0) + 1
        self.df = df
        self.idf = {
            token: math.log(1 + (self.n_docs - freq + 0.5) / (freq + 0.5))
            for token, freq in df.items()
        }

    @property
    def size(self) -> int:
        return self.n_docs

    def scores(
        self,
        query_tokens: list[str],
        eligible: list[bool] | None = None,
    ) -> list[float]:
        if not self.n_docs or not query_tokens:
            return [0.0] * self.n_docs
        query_tf: dict[str, int] = {}
        for token in query_tokens:
            query_tf[token] = query_tf.get(token, 0) + 1

        results = [0.0] * self.n_docs
        for index, tokens in enumerate(self.doc_tokens):
            if eligible is not None and not eligible[index]:
                continue
            if not tokens:
                continue
            freqs: dict[str, int] = {}
            for token in tokens:
                freqs[token] = freqs.get(token, 0) + 1
            length_norm = 1 - self.b + self.b * (self.doc_len[index] / max(self.avgdl, 1e-9))
            score = 0.0
            for token, qtf in query_tf.items():
                tf = freqs.get(token)
                if not tf:
                    continue
                idf = self.idf.get(token, 0.0)
                denom = tf + self.k1 * length_norm
                score += idf * (tf * (self.k1 + 1) / denom) * qtf
            results[index] = score
        return results


def softmax(scores: list[float]) -> list[float]:
    if not scores:
        return []
    maximum = max(scores)
    exps = [math.exp(score - maximum) for score in scores]
    total = sum(exps)
    if total <= 0:
        return [0.0] * len(scores)
    return [value / total for value in exps]
