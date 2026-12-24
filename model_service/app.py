from __future__ import annotations

import asyncio
import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from huggingface_hub import snapshot_download
from pydantic import BaseModel, Field

from FlagEmbedding import BGEM3FlagModel, FlagReranker

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("model-service")

EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "BAAI/bge-m3")
RERANKER_MODEL = os.getenv("RERANKER_MODEL", "BAAI/bge-reranker-v2-m3")
RERANKER_ENABLED = os.getenv("RERANKER_ENABLED", "true").lower() in {"1", "true", "yes"}
PRELOAD_MODELS = os.getenv("PRELOAD_MODELS", "true").lower() in {"1", "true", "yes"}
DEVICE = os.getenv("DEVICE", "auto")
USE_FP16 = os.getenv("USE_FP16", "auto")
BATCH_SIZE = int(os.getenv("BATCH_SIZE", "16"))
MODEL_CONCURRENCY = int(os.getenv("MODEL_CONCURRENCY", "2"))
MAX_LENGTH = int(os.getenv("MAX_LENGTH", "2048"))


def _resolve_device() -> str:
    if DEVICE != "auto":
        return DEVICE
    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def _resolve_fp16(device: str) -> bool:
    if USE_FP16 != "auto":
        return USE_FP16.lower() in {"1", "true", "yes"}
    return device == "cuda"


DEVICE_RESOLVED = _resolve_device()
FP16_RESOLVED = _resolve_fp16(DEVICE_RESOLVED)


def model_source(repo_id: str) -> str:
    """Return a local model directory for a Hub repo id.

    FlagEmbedding resolves repo ids with ``snapshot_download`` and only skips
    flax/rust/tf files. For BGE-M3 that also fetches a 2.2 GB ONNX export and
    the demo images, which doubles the first-run download. Restrict the
    prefetch to root-level config, tokenizer and weight files, then hand
    FlagEmbedding the local path so it does not download the repo again.
    """
    if Path(repo_id).exists():
        return repo_id
    patterns = [
        "*.json",
        "*.model",
        "*.txt",
        "*.safetensors",
        "*.bin",
        "*.pt",
        "1_Pooling/*.json",
    ]
    try:
        return snapshot_download(repo_id=repo_id, allow_patterns=patterns)
    except Exception as exc:
        # A restart should not fail just because the Hub is unreachable when
        # the weights were downloaded on a previous run.
        logger.warning(
            "Hub lookup for %s failed (%s); retrying from the local cache",
            repo_id,
            str(exc)[:200],
        )
        return snapshot_download(
            repo_id=repo_id, allow_patterns=patterns, local_files_only=True
        )


class ModelHolder:
    def __init__(self) -> None:
        self.embedding_model: BGEM3FlagModel | None = None
        self.reranker: FlagReranker | None = None
        self.loading_lock = threading.Lock()
        self.inference_gate = asyncio.Semaphore(max(1, MODEL_CONCURRENCY))
        self.error: str | None = None
        self.loaded_at: float | None = None

    @property
    def models_loaded(self) -> bool:
        if self.embedding_model is None:
            return False
        if RERANKER_ENABLED and self.reranker is None:
            return False
        return True

    def load_sync(self) -> None:
        with self.loading_lock:
            if self.models_loaded:
                return
            try:
                if self.embedding_model is None:
                    logger.info(
                        "Loading embedding model %s on %s (fp16=%s)",
                        EMBEDDING_MODEL,
                        DEVICE_RESOLVED,
                        FP16_RESOLVED,
                    )
                    started = time.perf_counter()
                    self.embedding_model = BGEM3FlagModel(
                        model_source(EMBEDDING_MODEL),
                        use_fp16=FP16_RESOLVED,
                        device=DEVICE_RESOLVED,
                    )
                    logger.info(
                        "Embedding model loaded in %.1fs",
                        time.perf_counter() - started,
                    )
                if RERANKER_ENABLED and self.reranker is None:
                    logger.info(
                        "Loading reranker %s on %s", RERANKER_MODEL, DEVICE_RESOLVED
                    )
                    started = time.perf_counter()
                    self.reranker = FlagReranker(
                        model_source(RERANKER_MODEL),
                        use_fp16=FP16_RESOLVED,
                        device=DEVICE_RESOLVED,
                    )
                    logger.info(
                        "Reranker loaded in %.1fs", time.perf_counter() - started
                    )
                self.error = None
                self.loaded_at = time.time()
            except Exception as exc:
                self.error = str(exc)
                logger.exception("Failed to load models")
                raise

    async def ensure_loaded(self) -> None:
        if self.models_loaded:
            return
        try:
            await asyncio.to_thread(self.load_sync)
        except Exception as exc:
            raise HTTPException(
                status_code=503, detail=f"模型加载失败：{str(exc)[:400]}"
            ) from exc


holder = ModelHolder()


class EmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=256)
    max_length: int = MAX_LENGTH
    return_sparse: bool = True


class RerankRequest(BaseModel):
    query: str = Field(min_length=1)
    documents: list[str] = Field(min_length=1, max_length=128)
    batch_size: int = BATCH_SIZE


@asynccontextmanager
async def lifespan(app: FastAPI):
    warm_task: asyncio.Task | None = None
    if PRELOAD_MODELS:
        async def _warm() -> None:
            try:
                await holder.ensure_loaded()
                logger.info("Models preloaded")
            except Exception as exc:
                logger.error("Preload failed: %s", exc)

        warm_task = asyncio.create_task(_warm())
    yield
    if warm_task and not warm_task.done():
        warm_task.cancel()


app = FastAPI(
    title="TagRAG Model Service",
    version="1.0.0",
    lifespan=lifespan,
)


@app.get("/health")
async def health() -> dict:
    return {
        "status": "ok" if holder.models_loaded else ("loading" if holder.error is None else "error"),
        "models_loaded": holder.models_loaded,
        "embedding_model": EMBEDDING_MODEL,
        "reranker_model": RERANKER_MODEL if RERANKER_ENABLED else None,
        "device": DEVICE_RESOLVED,
        "fp16": FP16_RESOLVED,
        "error": holder.error,
    }


@app.post("/warmup")
async def warmup() -> dict:
    await holder.ensure_loaded()
    return {
        "detail": f"models ready on {DEVICE_RESOLVED}",
        "embedding_model": EMBEDDING_MODEL,
        "reranker_model": RERANKER_MODEL if RERANKER_ENABLED else None,
    }


@app.post("/embed")
async def embed(payload: EmbedRequest) -> dict:
    # Keep one output row per input row: the backend pairs dense/sparse vectors
    # with its chunk list positionally, so dropping blank texts would shift
    # every vector after them.
    texts = [text if text and text.strip() else " " for text in payload.texts]
    if len(texts) > 256:
        raise HTTPException(status_code=400, detail="单次最多 256 条文本")
    await holder.ensure_loaded()
    assert holder.embedding_model is not None
    max_length = max(32, min(payload.max_length, 8192))

    def _encode() -> dict:
        started = time.perf_counter()
        output = holder.embedding_model.encode(
            texts,
            batch_size=BATCH_SIZE,
            max_length=max_length,
            return_dense=True,
            return_sparse=payload.return_sparse,
            return_colbert_vecs=False,
        )
        # FlagEmbedding renamed ``dense_vecs`` to ``dense`` in 1.4. Accept both
        # so the service works across FlagEmbedding releases.
        dense_raw = output.get("dense")
        if dense_raw is None:
            dense_raw = output.get("dense_vecs")
        if dense_raw is None:
            raise RuntimeError(
                f"embedding output missing dense vectors: {sorted(output)}"
            )
        dense = np.asarray(dense_raw, dtype=np.float32)
        sparse_raw = output.get("lexical_weights") or []
        sparse: list[dict[str, float]] = []
        for weights in sparse_raw:
            item: dict[str, float] = {}
            if isinstance(weights, dict):
                for token_id, weight in weights.items():
                    value = float(weight)
                    if value > 0:
                        item[str(token_id)] = round(value, 6)
            sparse.append(item)
        logger.info(
            "embed %s texts in %.0fms", len(texts), (time.perf_counter() - started) * 1000
        )
        return {
            "dense": dense.tolist(),
            "sparse": sparse,
            "dim": int(dense.shape[1]) if dense.ndim == 2 else 0,
            "model": EMBEDDING_MODEL,
        }

    async with holder.inference_gate:
        return await asyncio.to_thread(_encode)


@app.post("/rerank")
async def rerank(payload: RerankRequest) -> dict:
    if not RERANKER_ENABLED:
        raise HTTPException(status_code=400, detail="Reranker disabled")
    await holder.ensure_loaded()
    assert holder.reranker is not None
    documents = [doc if doc.strip() else " " for doc in payload.documents]
    pairs = [[payload.query, doc] for doc in documents]

    def _score() -> dict:
        started = time.perf_counter()
        try:
            scores = holder.reranker.compute_score(
                pairs,
                normalize=True,
                batch_size=payload.batch_size,
                max_length=min(max_length_from_env(), 8192),
            )
        except TypeError:
            scores = holder.reranker.compute_score(pairs, normalize=True)
        if isinstance(scores, (float, int, np.floating)):
            scores_list = [float(scores)]
        else:
            scores_list = [float(score) for score in scores]
        scores_list = [max(0.0, min(1.0, score)) for score in scores_list]
        logger.info(
            "rerank %s pairs in %.0fms",
            len(pairs),
            (time.perf_counter() - started) * 1000,
        )
        return {
            "scores": [round(score, 6) for score in scores_list],
            "model": RERANKER_MODEL,
            "normalized": True,
        }

    async with holder.inference_gate:
        return await asyncio.to_thread(_score)


def max_length_from_env() -> int:
    return int(os.getenv("RERANK_MAX_LENGTH", "512"))


@app.get("/")
async def root() -> dict:
    return {
        "service": "TagRAG model service",
        "embedding": EMBEDDING_MODEL,
        "reranker": RERANKER_MODEL if RERANKER_ENABLED else None,
        "docs": "/docs",
    }
