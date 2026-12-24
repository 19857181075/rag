from __future__ import annotations

import logging
from typing import Any

from arq.connections import RedisSettings

from .clients.embeddings import model_client
from .clients.object_store import object_store
from .clients.parser import parser_service
from .clients.vector_store import vector_store
from .config import settings
from .db import dispose_db, init_db
from .services.ingestion import process_document

logger = logging.getLogger(__name__)


async def ingest_document(ctx: dict[str, Any], document_id: str) -> None:
    logger.info("Starting ingestion job for %s", document_id)
    await process_document(document_id)


async def startup(ctx: dict[str, Any]) -> None:
    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
    )
    await init_db()
    await object_store.ensure_bucket()
    try:
        await vector_store.ensure_collection()
    except Exception as exc:
        logger.error("Milvus not ready at worker startup: %s", exc)
    logger.info("TagRAG worker started")


async def shutdown(ctx: dict[str, Any]) -> None:
    await model_client.close()
    await parser_service.close()
    await dispose_db()
    logger.info("TagRAG worker stopped")


class WorkerSettings:
    functions = [ingest_document]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = RedisSettings.from_dsn(settings.redis_url)
    max_jobs = 2
    job_timeout = 3600
    keep_result = 3600
    max_tries = 1
    health_check_interval = 30
