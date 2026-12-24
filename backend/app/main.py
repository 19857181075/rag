from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from redis.asyncio import Redis
from sqlalchemy import text

from .api import chat, documents, kbs, qa, retrieval, stats, system, tags
from .clients.embeddings import model_client
from .clients.llm import llm_client
from .clients.object_store import object_store
from .clients.parser import parser_service
from .clients.vector_store import vector_store
from .config import settings
from .db import dispose_db, engine, init_db

logger = logging.getLogger(__name__)
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


def _configure_logging() -> None:
    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
    )
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("pymilvus").setLevel(logging.WARNING)
    logging.getLogger("jieba").setLevel(logging.WARNING)


async def _retry(description: str, func, attempts: int = 20, delay: float = 2.0) -> None:
    last_error: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            await func()
            return
        except Exception as exc:
            last_error = exc
            if attempt == attempts:
                break
            if attempt == 1 or attempt % 5 == 0:
                logger.warning(
                    "%s not ready (%s/%s): %s", description, attempt, attempts, exc
                )
            await asyncio.sleep(delay)
    raise RuntimeError(f"{description} 初始化失败：{last_error}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    _configure_logging()
    logger.info("Starting %s %s", settings.app_name, settings.app_version)
    await _retry("MySQL", init_db, attempts=30, delay=2)
    app.state.redis = Redis.from_url(settings.redis_url, decode_responses=False)
    await _retry("Redis", app.state.redis.ping, attempts=30, delay=2)
    app.state.arq = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    try:
        await _retry("MinIO", object_store.ensure_bucket, attempts=20, delay=2)
    except Exception as exc:
        logger.error("MinIO unavailable at startup: %s", exc)
    try:
        await _retry("Milvus", vector_store.ensure_collection, attempts=10, delay=3)
    except Exception as exc:
        logger.error("Milvus unavailable at startup: %s", exc)
    await model_client.start()
    logger.info("Application ready")
    try:
        yield
    finally:
        logger.info("Shutting down")
        try:
            await app.state.arq.aclose()
        except Exception:
            pass
        try:
            await app.state.redis.aclose()
        except Exception:
            pass
        await model_client.close()
        await llm_client.close()
        await parser_service.close()
        await dispose_db()


app = FastAPI(
    title=f"{settings.app_name} API",
    version=settings.app_version,
    lifespan=lifespan,
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_timing(request: Request, call_next):
    request_id = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
    started = time.perf_counter()
    response = await call_next(request)
    elapsed = (time.perf_counter() - started) * 1000
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Process-Time-Ms"] = f"{elapsed:.1f}"
    return response


@app.get("/health", include_in_schema=False)
async def health_live() -> dict:
    return {"status": "ok", "app": settings.app_name, "version": settings.app_version}


@app.get("/health/ready", include_in_schema=False)
async def health_ready() -> JSONResponse:
    try:
        async with engine.connect() as conn:
            await asyncio.wait_for(conn.execute(text("SELECT 1")), timeout=3)
        return JSONResponse({"status": "ready"})
    except Exception as exc:
        return JSONResponse(
            {"status": "not_ready", "detail": str(exc)[:200]}, status_code=503
        )


for module in (kbs, tags, documents, qa, chat, retrieval, stats, system):
    app.include_router(module.router, prefix=settings.api_prefix)

if STATIC_DIR.joinpath("index.html").exists():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")

    @app.get("/", include_in_schema=False)
    async def frontend_index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/favicon.svg", include_in_schema=False)
    async def favicon() -> FileResponse:
        path = STATIC_DIR / "favicon.svg"
        if path.exists():
            return FileResponse(path)
        return FileResponse(STATIC_DIR / "index.html")
else:

    @app.get("/", include_in_schema=False)
    async def api_root() -> dict:
        return {
            "name": settings.app_name,
            "version": settings.app_version,
            "docs": "/api/docs",
            "hint": "前端尚未构建；开发模式下请运行 frontend 的 npm run dev。",
        }
