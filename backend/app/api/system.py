from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from sqlalchemy import text

from ..clients.embeddings import model_client
from ..clients.llm import llm_client
from ..clients.object_store import object_store
from ..clients.parser import parser_service
from ..clients.vector_store import vector_store
from ..config import settings
from ..db import engine
from ..schemas import HealthComponent, HealthResponse, PublicConfig, WarmupResponse

router = APIRouter(prefix="/system", tags=["系统"])


async def _timed(name: str, coro) -> HealthComponent:
    started = time.perf_counter()
    try:
        ok, detail = await coro
        status = "ok" if ok else "down"
    except Exception as exc:
        status, detail = "down", str(exc)[:220]
    return HealthComponent(
        name=name,
        status=status,  # type: ignore[arg-type]
        detail=detail,
        latency_ms=round((time.perf_counter() - started) * 1000, 1),
    )


async def _db_health() -> tuple[bool, str]:
    async with engine.connect() as conn:
        await asyncio.wait_for(conn.execute(text("SELECT 1")), timeout=4)
    return True, "MySQL"


async def build_health(request: Request) -> HealthResponse:
    redis_ok = False
    redis_detail = "not initialized"
    redis = request.app.state.redis
    if redis is not None:
        try:
            await asyncio.wait_for(redis.ping(), timeout=3)
            redis_ok, redis_detail = True, "cache / queue"
        except Exception as exc:
            redis_detail = str(exc)[:200]

    results = await asyncio.gather(
        _timed("MySQL", _db_health()),
        _timed("MinIO", object_store.ping()),
        _timed("Milvus", vector_store.ping()),
        _timed("Model Service", model_client.health()),
        _timed("LLM", llm_client.health()),
        _timed("MinerU", parser_service.health()),
    )
    components = [
        HealthComponent(
            name="Redis",
            status="ok" if redis_ok else "down",
            detail=redis_detail,
        ),
        *results,
    ]

    by_name = {component.name: component for component in components}
    if settings.parser_mode.lower() == "pymupdf":
        by_name["MinerU"].status = "disabled"
        by_name["MinerU"].detail = "PARSER_MODE=pymupdf，使用本地兜底解析"
    elif settings.parser_mode.lower() == "auto" and by_name["MinerU"].status != "ok":
        by_name["MinerU"].status = "degraded"
        by_name["MinerU"].detail += "（自动降级到 PyMuPDF）"
    if not settings.llm_configured:
        by_name["LLM"].status = "disabled"
        by_name["LLM"].detail = "未配置，使用抽取式降级回答"
    elif by_name["LLM"].status != "ok":
        by_name["LLM"].status = "degraded"

    required = ["MySQL", "Redis", "MinIO", "Milvus", "Model Service"]
    overall = (
        "ok"
        if all(by_name[name].status == "ok" for name in required)
        else "degraded"
    )
    return HealthResponse(
        status=overall,
        app_name=settings.app_name,
        version=settings.app_version,
        environment=settings.app_env,
        components=components,
        timestamp=datetime.now(timezone.utc),
    )


@router.get("/health", response_model=HealthResponse)
async def health(request: Request) -> HealthResponse:
    return await build_health(request)


@router.get("/config", response_model=PublicConfig)
async def public_config() -> PublicConfig:
    return PublicConfig(
        app_name=settings.app_name,
        version=settings.app_version,
        environment=settings.app_env,
        llm_configured=settings.llm_configured,
        llm_model=settings.llm_model or None,
        rerank_enabled=settings.rerank_enabled,
        rerank_threshold=settings.rerank_threshold,
        qa_fuzzy_threshold=settings.qa_fuzzy_threshold,
        rrf_k=settings.rrf_k,
        parent_top_k=settings.parent_top_k,
        child_chunk_size=settings.child_chunk_size,
        parent_chunk_size=settings.parent_chunk_size,
        parser_mode=settings.parser_mode,
        milvus_collection=settings.milvus_collection,
    )


@router.post("/warmup", response_model=WarmupResponse)
async def warmup() -> WarmupResponse:
    ok, detail = await model_client.warmup()
    return WarmupResponse(ok=ok, detail=detail)
