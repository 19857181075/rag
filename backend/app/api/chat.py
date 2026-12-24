from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..core.text import compact_title, excerpt
from ..db import SessionLocal, get_session
from ..models import ChatMessage, ChatSession, new_id, utcnow
from ..schemas import (
    ChatRequest,
    MessageOut,
    SessionCreate,
    SessionDetail,
    SessionOut,
    SessionUpdate,
)
from ..services.chat_service import chat_streamer, sse_pack
from .utils import get_kb_or_404

router = APIRouter(prefix="/chat", tags=["问答"])
logger = logging.getLogger(__name__)


def _session_out(session: ChatSession, preview: str | None = None) -> SessionOut:
    out = SessionOut.model_validate(session)
    out.preview = excerpt(preview, 90) if preview else None
    return out


@router.get("/sessions", response_model=list[SessionOut])
async def list_sessions(
    kb_id: str = Query(...),
    limit: int = Query(default=40, ge=1, le=100),
    session: AsyncSession = Depends(get_session),
) -> list[SessionOut]:
    await get_kb_or_404(session, kb_id)
    last_content = (
        select(ChatMessage.content)
        .where(ChatMessage.session_id == ChatSession.id)
        .order_by(ChatMessage.created_at.desc())
        .limit(1)
        .correlate(ChatSession)
        .scalar_subquery()
    )
    rows = (
        await session.execute(
            select(ChatSession, last_content)
            .where(ChatSession.kb_id == kb_id)
            .order_by(ChatSession.updated_at.desc())
            .limit(limit)
        )
    ).all()
    return [_session_out(item, preview) for item, preview in rows]


@router.post("/sessions", response_model=SessionOut, status_code=201)
async def create_session(
    payload: SessionCreate,
    session: AsyncSession = Depends(get_session),
) -> SessionOut:
    await get_kb_or_404(session, payload.kb_id)
    chat_session = ChatSession(
        id=new_id(),
        kb_id=payload.kb_id,
        title=payload.title.strip() or "新对话",
    )
    session.add(chat_session)
    await session.commit()
    return _session_out(chat_session)


@router.get("/sessions/{session_id}", response_model=SessionDetail)
async def get_session_detail(
    session_id: str,
    session: AsyncSession = Depends(get_session),
) -> SessionDetail:
    chat_session = await session.get(ChatSession, session_id)
    if chat_session is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    messages = (
        await session.execute(
            select(ChatMessage)
            .where(ChatMessage.session_id == session_id)
            .order_by(ChatMessage.created_at.asc())
        )
    ).scalars().all()
    return SessionDetail(
        session=_session_out(chat_session, messages[-1].content if messages else None),
        messages=[MessageOut.model_validate(message) for message in messages],
    )


@router.patch("/sessions/{session_id}", response_model=SessionOut)
async def rename_session(
    session_id: str,
    payload: SessionUpdate,
    session: AsyncSession = Depends(get_session),
) -> SessionOut:
    chat_session = await session.get(ChatSession, session_id)
    if chat_session is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    chat_session.title = payload.title.strip()
    await session.commit()
    return _session_out(chat_session)


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(
    session_id: str,
    session: AsyncSession = Depends(get_session),
) -> Response:
    chat_session = await session.get(ChatSession, session_id)
    if chat_session is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    await session.delete(chat_session)
    await session.commit()
    return Response(status_code=204)


@router.post("/stream")
async def stream_chat(payload: ChatRequest, request: Request) -> StreamingResponse:
    async with SessionLocal() as db:
        await get_kb_or_404(db, payload.kb_id)
        if payload.session_id:
            chat_session = await db.get(ChatSession, payload.session_id)
            if chat_session is None:
                raise HTTPException(status_code=404, detail="会话不存在")
            if chat_session.kb_id != payload.kb_id:
                raise HTTPException(status_code=400, detail="会话与知识库不匹配")
        else:
            chat_session = ChatSession(
                id=new_id(),
                kb_id=payload.kb_id,
                title=compact_title(payload.query, 36),
                message_count=0,
            )
            db.add(chat_session)

        history_rows = (
            await db.execute(
                select(ChatMessage)
                .where(ChatMessage.session_id == chat_session.id)
                .order_by(desc(ChatMessage.created_at))
                .limit(settings.chat_history_messages)
            )
        ).scalars().all()
        history = [
            {"role": row.role, "content": row.content} for row in reversed(history_rows)
        ]

        user_message_id = new_id()
        db.add(
            ChatMessage(
                id=user_message_id,
                session_id=chat_session.id,
                role="user",
                content=payload.query,
                meta={
                    "tag_ids": payload.tag_ids,
                    "kb_id": payload.kb_id,
                },
            )
        )
        chat_session.message_count += 1
        chat_session.updated_at = utcnow()
        await db.commit()
        session_id = chat_session.id
        title = chat_session.title

    redis = request.app.state.redis

    async def event_generator():
        try:
            async for event in chat_streamer.stream(
                session_id=session_id,
                user_message_id=user_message_id,
                kb_id=payload.kb_id,
                query=payload.query,
                tag_ids=payload.tag_ids,
                history=history,
                title=title,
                redis=redis,
            ):
                yield sse_pack(event)
        except Exception as exc:  # last-resort guard; streamer handles normal errors
            logger.exception("SSE stream crashed")
            yield sse_pack({"type": "error", "message": str(exc)[:400]})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
