from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..models import Tag, new_id
from ..schemas import TagCreate, TagOut, TagUpdate
from ..services.qa_layer import qa_layer
from .utils import get_kb_or_404, tag_usage_counts, tags_to_out

router = APIRouter(prefix="/tags", tags=["标签"])


@router.get("", response_model=list[TagOut])
async def list_tags(
    kb_id: str = Query(...),
    q: str | None = Query(default=None, max_length=80),
    session: AsyncSession = Depends(get_session),
) -> list[TagOut]:
    await get_kb_or_404(session, kb_id)
    statement = select(Tag).where(Tag.kb_id == kb_id)
    if q:
        statement = statement.where(Tag.name.contains(q, autoescape=True))
    rows = (
        await session.execute(statement.order_by(Tag.created_at.asc()))
    ).scalars().all()
    return await tags_to_out(session, kb_id, list(rows))


@router.post("", response_model=TagOut, status_code=201)
async def create_tag(
    payload: TagCreate,
    session: AsyncSession = Depends(get_session),
) -> TagOut:
    await get_kb_or_404(session, payload.kb_id)
    duplicate = await session.scalar(
        select(func.count(Tag.id)).where(
            Tag.kb_id == payload.kb_id,
            func.lower(Tag.name) == payload.name.lower(),
        )
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="该知识库中已存在同名标签")
    tag = Tag(
        id=new_id(),
        kb_id=payload.kb_id,
        name=payload.name,
        color=payload.color,
        description=payload.description,
    )
    session.add(tag)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(status_code=409, detail="该知识库中已存在同名标签") from exc
    items = await tags_to_out(session, payload.kb_id, [tag])
    return items[0]


@router.patch("/{tag_id}", response_model=TagOut)
async def update_tag(
    tag_id: str,
    payload: TagUpdate,
    session: AsyncSession = Depends(get_session),
) -> TagOut:
    tag = await session.get(Tag, tag_id)
    if tag is None:
        raise HTTPException(status_code=404, detail="标签不存在")
    provided = payload.model_fields_set
    if "name" in provided and payload.name is not None:
        duplicate = await session.scalar(
            select(func.count(Tag.id)).where(
                Tag.kb_id == tag.kb_id,
                Tag.id != tag.id,
                func.lower(Tag.name) == payload.name.lower(),
            )
        )
        if duplicate:
            raise HTTPException(status_code=409, detail="该知识库中已存在同名标签")
        tag.name = payload.name
    if "description" in provided and payload.description is not None:
        tag.description = payload.description
    if "color" in provided and payload.color is not None:
        tag.color = payload.color
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(status_code=409, detail="该知识库中已存在同名标签") from exc
    counts = await tag_usage_counts(session, tag.kb_id)
    doc_count, qa_count = counts.get(tag.id, (0, 0))
    result = TagOut.model_validate(tag)
    result.document_count = doc_count
    result.qa_count = qa_count
    result.usage_count = doc_count + qa_count
    return result


@router.delete("/{tag_id}", status_code=204)
async def delete_tag(
    tag_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> Response:
    tag = await session.get(Tag, tag_id)
    if tag is None:
        raise HTTPException(status_code=404, detail="标签不存在")
    kb_id = tag.kb_id
    await session.delete(tag)
    await session.commit()
    await qa_layer.invalidate(request.app.state.redis, kb_id)
    return Response(status_code=204)
