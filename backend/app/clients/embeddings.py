from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass

import httpx

from ..config import settings

logger = logging.getLogger(__name__)


class ModelServiceError(RuntimeError):
    pass


@dataclass
class EmbeddingBatch:
    dense: list[list[float]]
    sparse: list[dict[int, float]]

    def __len__(self) -> int:
        return len(self.dense)


class ModelServiceClient:
    def __init__(self) -> None:
        self._client: httpx.AsyncClient | None = None
        self._lock = asyncio.Lock()

    async def start(self) -> None:
        if self._client is None:
            async with self._lock:
                if self._client is None:
                    self._client = httpx.AsyncClient(
                        base_url=settings.model_service_url.rstrip("/"),
                        timeout=httpx.Timeout(settings.model_service_timeout, connect=8.0),
                    )

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _get_client(self) -> httpx.AsyncClient:
        await self.start()
        assert self._client is not None
        return self._client

    async def _post_with_retry(
        self,
        path: str,
        payload: dict,
        *,
        timeout: float | None = None,
    ) -> dict:
        client = await self._get_client()
        last_error: Exception | None = None
        for attempt in range(3):
            try:
                response = await client.post(
                    path,
                    json=payload,
                    timeout=timeout or settings.model_service_timeout,
                )
                if response.status_code >= 500:
                    raise ModelServiceError(
                        f"模型服务暂时不可用（HTTP {response.status_code}）"
                    )
                if response.status_code >= 400:
                    detail = response.text[:500]
                    raise ModelServiceError(f"模型服务请求失败：{detail}")
                return response.json()
            except (httpx.TimeoutException, httpx.TransportError, ModelServiceError) as exc:
                last_error = exc
                if attempt < 2:
                    await asyncio.sleep(0.8 * (attempt + 1))
        raise ModelServiceError(str(last_error or "模型服务连接失败"))

    async def embed(
        self,
        texts: list[str],
        *,
        max_length: int | None = None,
    ) -> EmbeddingBatch:
        if not texts:
            return EmbeddingBatch(dense=[], sparse=[])
        batch_size = max(1, settings.embedding_batch_size)
        batches = [texts[i : i + batch_size] for i in range(0, len(texts), batch_size)]
        semaphore = asyncio.Semaphore(2)

        async def _one(batch: list[str]) -> EmbeddingBatch:
            async with semaphore:
                data = await self._post_with_retry(
                    "/embed",
                    {
                        "texts": batch,
                        "max_length": max_length or settings.embedding_max_length,
                        "return_sparse": True,
                    },
                )
                dense = data.get("dense") or []
                sparse_raw = data.get("sparse") or []
                if len(dense) != len(batch):
                    raise ModelServiceError("模型服务返回的稠密向量数量不匹配")
                if len(sparse_raw) != len(batch):
                    raise ModelServiceError("模型服务返回的稀疏向量数量不匹配")
                sparse: list[dict[int, float]] = []
                for item in sparse_raw:
                    converted: dict[int, float] = {}
                    if isinstance(item, dict):
                        for token, weight in item.items():
                            try:
                                token_id = int(token)
                            except (TypeError, ValueError):
                                continue
                            value = float(weight)
                            if value > 0:
                                converted[token_id] = value
                    sparse.append(converted)
                if dense and len(dense[0]) != settings.embedding_dim:
                    raise ModelServiceError(
                        f"向量维度不匹配：期望 {settings.embedding_dim}，"
                        f"实际 {len(dense[0])}"
                    )
                return EmbeddingBatch(dense=dense, sparse=sparse)

        results = await asyncio.gather(*(_one(batch) for batch in batches))
        dense_all: list[list[float]] = []
        sparse_all: list[dict[int, float]] = []
        for result in results:
            dense_all.extend(result.dense)
            sparse_all.extend(result.sparse)
        return EmbeddingBatch(dense=dense_all, sparse=sparse_all)

    async def rerank(
        self,
        query: str,
        documents: list[str],
        *,
        batch_size: int | None = None,
    ) -> list[float]:
        if not documents:
            return []
        data = await self._post_with_retry(
            "/rerank",
            {
                "query": query,
                "documents": documents,
                "batch_size": batch_size or settings.rerank_batch_size,
            },
            timeout=max(settings.model_service_timeout, 300),
        )
        scores = data.get("scores") or []
        if len(scores) != len(documents):
            raise ModelServiceError("重排序服务返回的分数数量不匹配")
        return [float(score) for score in scores]

    async def health(self) -> tuple[bool, str]:
        try:
            await self.start()
            client = await self._get_client()
            response = await client.get("/health", timeout=3.0)
            if response.status_code != 200:
                return False, f"HTTP {response.status_code}"
            data = response.json()
            status = data.get("status", "unknown")
            if data.get("models_loaded"):
                return True, "BGE-M3 / reranker ready"
            return True, f"service={status}, models warming"
        except Exception as exc:
            return False, str(exc)[:240]

    async def warmup(self) -> tuple[bool, str]:
        try:
            data = await self._post_with_retry("/warmup", {}, timeout=600)
            return True, str(data.get("detail", "models warmed"))
        except Exception as exc:
            return False, str(exc)[:240]


model_client = ModelServiceClient()
