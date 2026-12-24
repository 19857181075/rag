from __future__ import annotations

import asyncio
import io
import logging

from minio import Minio
from minio.error import S3Error

from ..config import settings

logger = logging.getLogger(__name__)


class ObjectStore:
    """Thin async facade over the synchronous MinIO SDK."""

    def __init__(self) -> None:
        self._client: Minio | None = None
        self._lock = asyncio.Lock()

    @property
    def bucket(self) -> str:
        return settings.minio_bucket

    def _make_client(self) -> Minio:
        return Minio(
            settings.minio_endpoint,
            access_key=settings.minio_access_key,
            secret_key=settings.minio_secret_key,
            secure=settings.minio_secure,
        )

    async def _get_client(self) -> Minio:
        if self._client is None:
            async with self._lock:
                if self._client is None:
                    self._client = self._make_client()
        return self._client

    async def ensure_bucket(self) -> None:
        client = await self._get_client()

        def _ensure() -> None:
            if not client.bucket_exists(self.bucket):
                client.make_bucket(self.bucket)

        await asyncio.to_thread(_ensure)

    async def ping(self) -> tuple[bool, str]:
        try:
            client = await self._get_client()

            def _ping() -> bool:
                return client.bucket_exists(self.bucket)

            exists = await asyncio.to_thread(_ping)
            return True, f"bucket={self.bucket}" if exists else "bucket missing"
        except Exception as exc:  # pragma: no cover - infrastructure dependent
            return False, str(exc)[:240]

    async def put_bytes(
        self,
        key: str,
        data: bytes,
        content_type: str = "application/octet-stream",
    ) -> None:
        client = await self._get_client()

        def _put() -> None:
            client.put_object(
                self.bucket,
                key,
                io.BytesIO(data),
                length=len(data),
                content_type=content_type,
            )

        await asyncio.to_thread(_put)

    async def put_file(
        self,
        key: str,
        path: str,
        content_type: str = "application/octet-stream",
    ) -> None:
        client = await self._get_client()
        await asyncio.to_thread(
            client.fput_object,
            self.bucket,
            key,
            path,
            content_type=content_type,
        )

    async def get_bytes(self, key: str) -> bytes:
        client = await self._get_client()

        def _get() -> bytes:
            response = client.get_object(self.bucket, key)
            try:
                return response.read()
            finally:
                response.close()
                response.release_conn()

        return await asyncio.to_thread(_get)

    async def get_text(self, key: str) -> str:
        data = await self.get_bytes(key)
        return data.decode("utf-8", errors="replace")

    async def exists(self, key: str) -> bool:
        client = await self._get_client()

        def _stat() -> bool:
            try:
                client.stat_object(self.bucket, key)
                return True
            except S3Error as exc:
                if exc.code in {"NoSuchKey", "NoSuchObject"}:
                    return False
                raise

        return await asyncio.to_thread(_stat)

    async def delete_prefix(self, prefix: str) -> None:
        client = await self._get_client()

        def _delete() -> None:
            try:
                objects = client.list_objects(self.bucket, prefix=prefix, recursive=True)
                for obj in objects:
                    client.remove_object(self.bucket, obj.object_name)
            except S3Error:
                logger.exception("Failed deleting objects with prefix %s", prefix)

        await asyncio.to_thread(_delete)


object_store = ObjectStore()
