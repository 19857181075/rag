from __future__ import annotations

from collections.abc import Iterable

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import (
    Document,
    KnowledgeBase,
    QAPair,
    Tag,
    document_tags,
    qa_pair_tags,
)
from ..schemas import (
    DocumentDetail,
    DocumentOut,
    KnowledgeBaseOut,
    QAPairOut,
    TagOut,
)


async def get_kb_or_404(session: AsyncSession, kb_id: str) -> KnowledgeBase:
    kb = await session.get(KnowledgeBase, kb_id)
    if kb is None:
        raise HTTPException(status_code=404, detail="知识库不存在")
    return kb


async def resolve_tags(
    session: AsyncSession,
    kb_id: str,
    tag_ids: Iterable[str] | None,
) -> list[Tag]:
    ids = list(dict.fromkeys(tag_id for tag_id in (tag_ids or []) if tag_id))
    if not ids:
        return []
    rows = (
        await session.execute(
            select(Tag).where(Tag.kb_id == kb_id, Tag.id.in_(ids))
        )
    ).scalars().all()
    if len(rows) != len(ids):
        raise HTTPException(status_code=400, detail="包含不属于该知识库的标签")
    order = {tag_id: index for index, tag_id in enumerate(ids)}
    return sorted(rows, key=lambda tag: order[tag.id])


async def tag_usage_counts(
    session: AsyncSession,
    kb_id: str,
) -> dict[str, tuple[int, int]]:
    doc_rows = (
        await session.execute(
            select(document_tags.c.tag_id, func.count(document_tags.c.document_id))
            .join(Tag, Tag.id == document_tags.c.tag_id)
            .where(Tag.kb_id == kb_id)
            .group_by(document_tags.c.tag_id)
        )
    ).all()
    qa_rows = (
        await session.execute(
            select(qa_pair_tags.c.tag_id, func.count(qa_pair_tags.c.qa_pair_id))
            .join(Tag, Tag.id == qa_pair_tags.c.tag_id)
            .where(Tag.kb_id == kb_id)
            .group_by(qa_pair_tags.c.tag_id)
        )
    ).all()
    doc_counts = {tag_id: int(count) for tag_id, count in doc_rows}
    qa_counts = {tag_id: int(count) for tag_id, count in qa_rows}
    return {
        tag_id: (doc_counts.get(tag_id, 0), qa_counts.get(tag_id, 0))
        for tag_id in set(doc_counts) | set(qa_counts)
    }


async def tags_to_out(session: AsyncSession, kb_id: str, tags: list[Tag]) -> list[TagOut]:
    counts = await tag_usage_counts(session, kb_id)
    result: list[TagOut] = []
    for tag in tags:
        doc_count, qa_count = counts.get(tag.id, (0, 0))
        item = TagOut.model_validate(tag)
        item.document_count = doc_count
        item.qa_count = qa_count
        item.usage_count = doc_count + qa_count
        result.append(item)
    return result


async def kb_to_out(
    session: AsyncSession,
    kb: KnowledgeBase,
) -> KnowledgeBaseOut:
    document_count = int(
        await session.scalar(
            select(func.count(Document.id)).where(Document.kb_id == kb.id)
        )
        or 0
    )
    ready_count = int(
        await session.scalar(
            select(func.count(Document.id)).where(
                Document.kb_id == kb.id, Document.status == "ready"
            )
        )
        or 0
    )
    chunk_count = int(
        await session.scalar(
            select(func.coalesce(func.sum(Document.chunk_count), 0)).where(
                Document.kb_id == kb.id
            )
        )
        or 0
    )
    qa_count = int(
        await session.scalar(
            select(func.count(QAPair.id)).where(QAPair.kb_id == kb.id)
        )
        or 0
    )
    tag_count = int(
        await session.scalar(select(func.count(Tag.id)).where(Tag.kb_id == kb.id))
        or 0
    )
    out = KnowledgeBaseOut.model_validate(kb)
    out.document_count = document_count
    out.ready_document_count = ready_count
    out.chunk_count = chunk_count
    out.qa_count = qa_count
    out.tag_count = tag_count
    return out


def document_to_out(document: Document) -> DocumentOut:
    return DocumentOut.model_validate(document)


def document_to_detail(document: Document) -> DocumentDetail:
    base = DocumentOut.model_validate(document)
    return DocumentDetail(
        **base.model_dump(),
        markdown_text=document.markdown_text,
        sha256=document.sha256,
        markdown_available=bool(document.markdown_text),
        raw_available=bool(document.raw_object_key),
    )


def qa_to_out(pair: QAPair) -> QAPairOut:
    return QAPairOut.model_validate(pair)
