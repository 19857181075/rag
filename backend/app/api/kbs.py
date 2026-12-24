from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from redis.asyncio import Redis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..clients.object_store import object_store
from ..clients.vector_store import VectorStoreError, vector_store
from ..db import get_session
from ..models import Document, KnowledgeBase, new_id
from ..schemas import KnowledgeBaseCreate, KnowledgeBaseOut, KnowledgeBaseUpdate
from ..services.qa_layer import EXACT_PREFIX, VERSION_PREFIX
from .utils import get_kb_or_404, kb_to_out

router = APIRouter(prefix="/kbs", tags=["知识库"])
logger = logging.getLogger(__name__)


def get_redis(request: Request) -> Redis:
    return request.app.state.redis


@router.get("", response_model=list[KnowledgeBaseOut])
async def list_kbs(
    session: AsyncSession = Depends(get_session),
) -> list[KnowledgeBaseOut]:
    rows = (
        await session.execute(select(KnowledgeBase).order_by(KnowledgeBase.created_at.desc()))
    ).scalars().all()
    return [await kb_to_out(session, kb) for kb in rows]


@router.post("", response_model=KnowledgeBaseOut, status_code=201)
async def create_kb(
    payload: KnowledgeBaseCreate,
    session: AsyncSession = Depends(get_session),
) -> KnowledgeBaseOut:
    existing = await session.scalar(
        select(func.count(KnowledgeBase.id)).where(
            func.lower(KnowledgeBase.name) == payload.name.lower()
        )
    )
    if existing:
        raise HTTPException(status_code=409, detail="同名知识库已存在")
    kb = KnowledgeBase(
        id=new_id(),
        name=payload.name,
        description=payload.description,
        color=payload.color,
        icon=payload.icon,
    )
    session.add(kb)
    await session.commit()
    return await kb_to_out(session, kb)


@router.get("/{kb_id}", response_model=KnowledgeBaseOut)
async def get_kb(
    kb_id: str,
    session: AsyncSession = Depends(get_session),
) -> KnowledgeBaseOut:
    kb = await get_kb_or_404(session, kb_id)
    return await kb_to_out(session, kb)


@router.patch("/{kb_id}", response_model=KnowledgeBaseOut)
async def update_kb(
    kb_id: str,
    payload: KnowledgeBaseUpdate,
    session: AsyncSession = Depends(get_session),
) -> KnowledgeBaseOut:
    kb = await get_kb_or_404(session, kb_id)
    provided = payload.model_fields_set
    if "name" in provided and payload.name is not None:
        duplicate = await session.scalar(
            select(func.count(KnowledgeBase.id)).where(
                func.lower(KnowledgeBase.name) == payload.name.lower(),
                KnowledgeBase.id != kb_id,
            )
        )
        if duplicate:
            raise HTTPException(status_code=409, detail="同名知识库已存在")
        kb.name = payload.name
    if "description" in provided and payload.description is not None:
        kb.description = payload.description
    if "color" in provided and payload.color is not None:
        kb.color = payload.color
    if "icon" in provided and payload.icon is not None:
        kb.icon = payload.icon
    await session.commit()
    return await kb_to_out(session, kb)


@router.delete("/{kb_id}", status_code=204)
async def delete_kb(
    kb_id: str,
    session: AsyncSession = Depends(get_session),
    redis: Redis = Depends(get_redis),
) -> Response:
    kb = await get_kb_or_404(session, kb_id)
    document_ids = (
        await session.execute(select(Document.id).where(Document.kb_id == kb_id))
    ).scalars().all()

    try:
        await vector_store.delete_kb(kb_id)
    except (VectorStoreError, Exception) as exc:
        logger.error("Failed to delete Milvus data for KB %s: %s", kb_id, exc)
        raise HTTPException(status_code=502, detail=f"Milvus 清理失败：{exc}") from exc

    semaphore = asyncio.Semaphore(5)

    async def cleanup_objects(doc_id: str) -> None:
        async with semaphore:
            for prefix in (f"raw/{doc_id}/", f"assets/{doc_id}/", f"markdown/{doc_id}.md"):
                try:
                    await object_store.delete_prefix(prefix)
                except Exception:
                    logger.warning("Failed to delete %s", prefix)

    await asyncio.gather(*(cleanup_objects(doc_id) for doc_id in document_ids))
    try:
        await redis.delete(EXACT_PREFIX + kb_id, VERSION_PREFIX + kb_id)
    except Exception:
        pass
    await session.delete(kb)
    await session.commit()
    return Response(status_code=204)
