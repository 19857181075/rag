from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..models import (
    ChatMessage,
    ChatSession,
    Document,
    KnowledgeBase,
    ParentChunk,
    QAPair,
    Tag,
)
from ..schemas import (
    DashboardStats,
    RecentDocument,
    RecentSession,
)

router = APIRouter(prefix="/stats", tags=["统计"])


@router.get("", response_model=DashboardStats)
async def dashboard_stats(
    session: AsyncSession = Depends(get_session),
) -> DashboardStats:
    kb_count = int(await session.scalar(select(func.count(KnowledgeBase.id))) or 0)
    document_count = int(await session.scalar(select(func.count(Document.id))) or 0)
    ready_count = int(
        await session.scalar(
            select(func.count(Document.id)).where(Document.status == "ready")
        )
        or 0
    )
    processing_count = int(
        await session.scalar(
            select(func.count(Document.id)).where(
                Document.status.in_(["queued", "processing"])
            )
        )
        or 0
    )
    chunk_count = int(
        await session.scalar(
            select(func.coalesce(func.sum(Document.chunk_count), 0))
        )
        or 0
    )
    parent_count = int(
        await session.scalar(select(func.count(ParentChunk.id))) or 0
    )
    qa_count = int(await session.scalar(select(func.count(QAPair.id))) or 0)
    tag_count = int(await session.scalar(select(func.count(Tag.id))) or 0)
    session_count = int(await session.scalar(select(func.count(ChatSession.id))) or 0)
    message_count = int(await session.scalar(select(func.count(ChatMessage.id))) or 0)
    storage_bytes = int(
        await session.scalar(select(func.coalesce(func.sum(Document.size_bytes), 0)))
        or 0
    )
    total_hits = int(
        await session.scalar(select(func.coalesce(func.sum(QAPair.hit_count), 0))) or 0
    )

    route_expr = ChatMessage.meta["route"].as_string()
    since = datetime.now(timezone.utc) - timedelta(days=7)
    route_rows = (
        await session.execute(
            select(route_expr, func.count(ChatMessage.id))
            .where(ChatMessage.role == "assistant", ChatMessage.created_at >= since)
            .group_by(route_expr)
        )
    ).all()
    route_breakdown = {
        (route or "unknown"): int(count) for route, count in route_rows
    }

    recent_documents = (
        await session.execute(
            select(Document).order_by(desc(Document.created_at)).limit(6)
        )
    ).scalars().all()
    recent_sessions = (
        await session.execute(
            select(ChatSession).order_by(desc(ChatSession.updated_at)).limit(5)
        )
    ).scalars().all()

    return DashboardStats(
        kb_count=kb_count,
        document_count=document_count,
        ready_document_count=ready_count,
        processing_document_count=processing_count,
        chunk_count=chunk_count,
        parent_count=parent_count,
        qa_count=qa_count,
        tag_count=tag_count,
        session_count=session_count,
        message_count=message_count,
        storage_bytes=storage_bytes,
        total_hits=total_hits,
        route_breakdown=route_breakdown,
        recent_documents=[
            RecentDocument(
                id=doc.id,
                title=doc.title,
                status=doc.status,
                progress=doc.progress,
                created_at=doc.created_at,
            )
            for doc in recent_documents
        ],
        recent_sessions=[
            RecentSession(
                id=item.id,
                kb_id=item.kb_id,
                title=item.title,
                updated_at=item.updated_at,
                message_count=item.message_count,
            )
            for item in recent_sessions
        ],
    )
