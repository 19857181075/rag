from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from threading import Lock

from pymilvus import (
    AnnSearchRequest,
    DataType,
    MilvusClient,
    RRFRanker,
)

from ..config import settings

logger = logging.getLogger(__name__)


class VectorStoreError(RuntimeError):
    pass


@dataclass
class VectorRecord:
    id: str
    kb_id: str
    doc_id: str
    parent_id: str
    dense: list[float]
    sparse: dict[int, float]


@dataclass
class VectorHit:
    child_id: str
    parent_id: str
    doc_id: str
    score: float
    rank: int


def _quote(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


class VectorStore:
    def __init__(self) -> None:
        self._client: MilvusClient | None = None
        self._ready = False
        self._lock = asyncio.Lock()
        self._thread_lock = Lock()

    @property
    def collection(self) -> str:
        return settings.milvus_collection

    def _new_client(self) -> MilvusClient:
        kwargs: dict = {"uri": settings.milvus_uri}
        if settings.milvus_token:
            kwargs["token"] = settings.milvus_token
        return MilvusClient(**kwargs)

    @staticmethod
    def _build_schema():
        schema = MilvusClient.create_schema(
            auto_id=False,
            enable_dynamic_field=False,
        )
        schema.add_field(
            field_name="id",
            datatype=DataType.VARCHAR,
            is_primary=True,
            max_length=64,
        )
        schema.add_field(
            field_name="kb_id", datatype=DataType.VARCHAR, max_length=64
        )
        schema.add_field(
            field_name="doc_id", datatype=DataType.VARCHAR, max_length=64
        )
        schema.add_field(
            field_name="parent_id", datatype=DataType.VARCHAR, max_length=64
        )
        schema.add_field(
            field_name="dense",
            datatype=DataType.FLOAT_VECTOR,
            dim=settings.milvus_dim,
        )
        schema.add_field(
            field_name="sparse", datatype=DataType.SPARSE_FLOAT_VECTOR
        )
        return schema

    async def ensure_collection(self) -> None:
        if self._ready:
            return
        async with self._lock:
            if self._ready:
                return
            await asyncio.to_thread(self._ensure_collection_sync)
            self._ready = True

    def _ensure_collection_sync(self) -> None:
        client = self._client or self._new_client()
        self._client = client
        with self._thread_lock:
            if not client.has_collection(self.collection):
                index_params = client.prepare_index_params()
                index_params.add_index(
                    field_name="dense",
                    index_type="HNSW",
                    metric_type="COSINE",
                    params={"M": 16, "efConstruction": 200},
                )
                index_params.add_index(
                    field_name="sparse",
                    index_type="SPARSE_INVERTED_INDEX",
                    metric_type="IP",
                    params={"drop_ratio_build": 0.2},
                )
                client.create_collection(
                    collection_name=self.collection,
                    schema=self._build_schema(),
                    index_params=index_params,
                    consistency_level="Strong",
                )
                logger.info("Created Milvus collection %s", self.collection)
            client.load_collection(self.collection)
            logger.info("Milvus collection %s loaded", self.collection)

    async def ping(self) -> tuple[bool, str]:
        try:
            client = self._client or self._new_client()
            collections = await asyncio.to_thread(client.list_collections)
            return True, f"{len(collections)} collections"
        except Exception as exc:
            return False, str(exc)[:240]

    async def upsert(self, records: list[VectorRecord]) -> int:
        if not records:
            return 0
        await self.ensure_collection()

        def _upsert() -> int:
            assert self._client is not None
            data = [
                {
                    "id": record.id,
                    "kb_id": record.kb_id,
                    "doc_id": record.doc_id,
                    "parent_id": record.parent_id,
                    "dense": record.dense,
                    "sparse": record.sparse,
                }
                for record in records
            ]
            for offset in range(0, len(data), 200):
                self._client.upsert(collection_name=self.collection, data=data[offset : offset + 200])
            return len(data)

        return await asyncio.to_thread(_upsert)

    async def delete_document(self, doc_id: str) -> None:
        await self.ensure_collection()

        def _delete() -> None:
            assert self._client is not None
            self._client.delete(
                collection_name=self.collection,
                filter=f'doc_id == "{_quote(doc_id)}"',
            )

        await asyncio.to_thread(_delete)

    async def delete_kb(self, kb_id: str) -> None:
        await self.ensure_collection()

        def _delete() -> None:
            assert self._client is not None
            self._client.delete(
                collection_name=self.collection,
                filter=f'kb_id == "{_quote(kb_id)}"',
            )

        await asyncio.to_thread(_delete)

    async def hybrid_search(
        self,
        *,
        dense: list[float],
        sparse: dict[int, float],
        kb_id: str,
        doc_ids: list[str] | None,
        limit: int,
    ) -> list[VectorHit]:
        await self.ensure_collection()
        if doc_ids is not None and not doc_ids:
            return []
        expr = f'kb_id == "{_quote(kb_id)}"'
        if doc_ids is not None:
            id_list = ", ".join(f'"{_quote(doc_id)}"' for doc_id in doc_ids)
            expr += f" and doc_id in [{id_list}]"

        def _search() -> list[VectorHit]:
            assert self._client is not None
            requests = [
                AnnSearchRequest(
                    data=[dense],
                    anns_field="dense",
                    param={
                        "metric_type": "COSINE",
                        "params": {"ef": settings.milvus_ef},
                    },
                    limit=limit,
                    expr=expr,
                ),
                AnnSearchRequest(
                    data=[sparse],
                    anns_field="sparse",
                    param={"metric_type": "IP", "params": {}},
                    limit=limit,
                    expr=expr,
                ),
            ]
            try:
                results = self._client.hybrid_search(
                    collection_name=self.collection,
                    reqs=requests,
                    ranker=RRFRanker(k=settings.rrf_k),
                    limit=limit,
                    output_fields=["parent_id", "doc_id"],
                )
            except Exception as exc:
                raise VectorStoreError(str(exc)) from exc
            hits: list[VectorHit] = []
            if not results:
                return hits
            for rank, hit in enumerate(results[0], start=1):
                entity = hit.get("entity") or {}
                child_id = str(hit.get("id") or entity.get("id") or "")
                parent_id = str(entity.get("parent_id") or "")
                doc_id = str(entity.get("doc_id") or "")
                if not child_id or not parent_id:
                    continue
                hits.append(
                    VectorHit(
                        child_id=child_id,
                        parent_id=parent_id,
                        doc_id=doc_id,
                        score=float(hit.get("distance", 0.0)),
                        rank=rank,
                    )
                )
            return hits

        return await asyncio.to_thread(_search)


vector_store = VectorStore()
