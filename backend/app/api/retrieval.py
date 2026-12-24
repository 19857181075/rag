from __future__ import annotations

import time

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..schemas import RetrievalInspectRequest
from ..services.qa_layer import qa_layer
from ..services.retrieval import RetrievalError, retrieval_service
from .utils import get_kb_or_404

router = APIRouter(prefix="/retrieval", tags=["检索实验室"])


@router.post("/inspect")
async def inspect_retrieval(
    payload: RetrievalInspectRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    await get_kb_or_404(session, payload.kb_id)
    started = time.perf_counter()
    qa_payload = None
    if payload.include_qa:
        qa_result = await qa_layer.lookup(
            session,
            request.app.state.redis,
            payload.kb_id,
            payload.query,
            payload.tag_ids,
        )
        qa_payload = {
            "route": qa_result.route,
            "confidence": round(qa_result.confidence, 6),
            "matched_question": qa_result.matched_question,
            "answer": qa_result.answer,
            "qa_id": qa_result.qa_id,
            "candidates": qa_result.candidates,
            "elapsed_ms": round(qa_result.elapsed_ms, 2),
            "diagnostics": qa_result.diagnostics,
        }

    retrieval_payload = None
    error = None
    try:
        outcome = await retrieval_service.retrieve(
            session,
            kb_id=payload.kb_id,
            query=payload.query,
            tag_ids=payload.tag_ids,
            include_debug=True,
        )
        retrieval_payload = {
            "queries": outcome.variants,
            "sources": outcome.sources,
            "source_count": len(outcome.sources),
            "rerank_applied": outcome.rerank_applied,
            "trace": outcome.trace,
        }
    except RetrievalError as exc:
        error = str(exc)
    except Exception as exc:
        error = f"检索异常：{str(exc)[:400]}"

    return {
        "kb_id": payload.kb_id,
        "query": payload.query,
        "tag_ids": payload.tag_ids,
        "qa": qa_payload,
        "retrieval": retrieval_payload,
        "retrieval_error": error,
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
    }
