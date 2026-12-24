from __future__ import annotations

import json
import logging
import time
from collections.abc import AsyncIterator
from datetime import datetime, timezone

from sqlalchemy import update

from ..clients.llm import LLMError, llm_client
from ..config import settings
from ..core.fusion import build_context
from ..core.prompts import (
    ANSWER_SYSTEM,
    ANSWER_USER,
    extractive_answer,
    format_history,
)
from ..db import SessionLocal
from ..models import ChatMessage, ChatSession, new_id, utcnow
from .qa_layer import QAResult, qa_layer
from .retrieval import RetrievalError, retrieval_service

logger = logging.getLogger(__name__)


class ChatStreamer:
    async def stream(
        self,
        *,
        session_id: str,
        user_message_id: str,
        kb_id: str,
        query: str,
        tag_ids: list[str],
        history: list[dict],
        title: str,
        redis,
    ) -> AsyncIterator[dict]:
        yield {
            "type": "meta",
            "session_id": session_id,
            "user_message_id": user_message_id,
            "title": title,
        }
        started = time.perf_counter()
        route = "rag"
        confidence = 0.0
        citations: list[dict] = []
        trace: dict = {}
        answer_parts: list[str] = []

        try:
            yield {"type": "status", "stage": "检查高频问答", "detail": "Redis 精确匹配 → BM25 语义兜底"}
            t0 = time.perf_counter()
            qa_result: QAResult | None = None
            try:
                async with SessionLocal() as db:
                    qa_result = await qa_layer.lookup(
                        db, redis, kb_id, query, tag_ids
                    )
            except Exception as exc:
                logger.warning("QA layer failed, falling back to RAG: %s", exc)

            qa_payload = _qa_payload(qa_result) if qa_result else None
            if qa_result and qa_result.route in {"exact", "fuzzy_bm25"}:
                route = qa_result.route
                confidence = qa_result.confidence
                answer = qa_result.answer or ""
                trace = {
                    "qa": qa_payload,
                    "timings": {
                        "qa_ms": round((time.perf_counter() - t0) * 1000, 1),
                        "total_ms": round((time.perf_counter() - started) * 1000, 1),
                    },
                }
                yield {
                    "type": "route",
                    "route": route,
                    "confidence": round(confidence, 6),
                    "qa": qa_payload,
                }
                yield {"type": "sources", "citations": []}
                yield {"type": "trace", "trace": trace}
                answer_parts.append(answer)
                if answer:
                    yield {"type": "delta", "content": answer}
                assistant_id = await self._save_assistant(
                    session_id=session_id,
                    content=answer,
                    meta={
                        "route": route,
                        "confidence": confidence,
                        "qa": qa_payload,
                        "citations": [],
                        "trace": trace,
                    },
                )
                yield {
                    "type": "done",
                    "session_id": session_id,
                    "message_id": assistant_id,
                    "route": route,
                    "citations": [],
                    "trace": trace,
                    "created_at": datetime.now(timezone.utc).isoformat(),
                }
                return

            yield {
                "type": "route",
                "route": "rag",
                "confidence": 0.0,
                "qa": qa_payload,
            }
            yield {
                "type": "status",
                "stage": "规划检索变体",
                "detail": "原始问题 · 假设性问题 · 子查询",
            }
            retrieval_started = time.perf_counter()
            try:
                async with SessionLocal() as db:
                    outcome = await retrieval_service.retrieve(
                        db,
                        kb_id=kb_id,
                        query=query,
                        tag_ids=tag_ids,
                        include_debug=True,
                    )
            except RetrievalError as exc:
                yield {"type": "error", "message": str(exc)}
                return
            retrieval_ms = round((time.perf_counter() - retrieval_started) * 1000, 1)
            trace = outcome.trace
            trace.setdefault("timings", {})["pipeline_total_ms"] = round(
                (time.perf_counter() - t0) * 1000, 1
            )
            yield {"type": "status", "stage": "召回完成", "detail": f"{retrieval_ms:.0f} ms"}
            yield {"type": "trace", "trace": trace}

            if outcome.sources:
                confidence = max(
                    (float(source.get("score") or 0) for source in outcome.sources),
                    default=0.0,
                )
                context, citations = build_context(
                    outcome.sources,
                    max_chars=settings.context_max_chars,
                )
                yield {"type": "sources", "citations": citations}
                yield {
                    "type": "status",
                    "stage": "生成回答",
                    "detail": f"已选择 {len(citations)} 个父块",
                }
                answer = ""
                if llm_client.configured:
                    messages = [
                        {"role": "system", "content": ANSWER_SYSTEM},
                        {
                            "role": "user",
                            "content": ANSWER_USER.format(
                                context=context,
                                history=format_history(
                                    history, settings.chat_history_messages
                                ),
                                query=query,
                            ),
                        },
                    ]
                    try:
                        async for delta in llm_client.stream(messages):
                            answer += delta
                            answer_parts.append(delta)
                            yield {"type": "delta", "content": delta}
                    except LLMError as exc:
                        logger.warning("LLM generation failed: %s", exc)
                        if not answer:
                            answer = extractive_answer(citations)
                            answer_parts.append(answer)
                            yield {"type": "delta", "content": answer}
                        else:
                            note = "\n\n> 生成中断，以上为当前可用内容。"
                            answer += note
                            answer_parts.append(note)
                            yield {"type": "delta", "content": note}
                else:
                    answer = extractive_answer(citations)
                    answer_parts.append(answer)
                    yield {"type": "delta", "content": answer}
            else:
                answer = (
                    "当前知识库中没有检索到足够相关的资料，暂时无法可靠回答。\n\n"
                    "可以尝试：补充更具体的关键词、调整标签筛选范围，"
                    "或确认相关文档已完成索引。"
                )
                answer_parts.append(answer)
                yield {"type": "sources", "citations": []}
                yield {"type": "delta", "content": answer}

            trace.setdefault("timings", {})["total_ms"] = round(
                (time.perf_counter() - started) * 1000, 1
            )
            meta = {
                "route": route,
                "confidence": confidence,
                "qa": qa_payload,
                "citations": citations,
                "trace": trace,
                "llm_configured": llm_client.configured,
                "model": settings.llm_model if llm_client.configured else None,
            }
            assistant_id = await self._save_assistant(
                session_id=session_id,
                content="".join(answer_parts).strip(),
                meta=meta,
            )
            yield {
                "type": "done",
                "session_id": session_id,
                "message_id": assistant_id,
                "route": route,
                "citations": citations,
                "trace": trace,
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
        except Exception as exc:
            logger.exception("Chat stream failed")
            yield {"type": "error", "message": f"处理失败：{str(exc)[:400]}"}

    async def _save_assistant(
        self,
        *,
        session_id: str,
        content: str,
        meta: dict,
    ) -> str | None:
        message_id = new_id()
        try:
            async with SessionLocal() as db:
                db.add(
                    ChatMessage(
                        id=message_id,
                        session_id=session_id,
                        role="assistant",
                        content=content or "（无内容）",
                        meta=meta,
                    )
                )
                await db.execute(
                    update(ChatSession)
                    .where(ChatSession.id == session_id)
                    .values(
                        message_count=ChatSession.message_count + 1,
                        updated_at=utcnow(),
                    )
                )
                await db.commit()
            return message_id
        except Exception:
            logger.exception("Failed to persist assistant message")
            return None


def _qa_payload(result: QAResult | None) -> dict | None:
    if result is None:
        return None
    return {
        "route": result.route,
        "confidence": round(result.confidence, 6),
        "matched_question": result.matched_question,
        "qa_id": result.qa_id,
        "candidates": result.candidates,
        "elapsed_ms": round(result.elapsed_ms, 2),
        "diagnostics": result.diagnostics,
    }


def sse_pack(event: dict) -> bytes:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")


chat_streamer = ChatStreamer()
