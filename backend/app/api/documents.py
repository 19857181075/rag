from __future__ import annotations

import hashlib
import logging
import mimetypes
from pathlib import Path, PurePosixPath
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..clients.object_store import object_store
from ..config import settings
from ..core.text import safe_filename
from ..db import get_session
from ..models import Document, ParentChunk, Tag, new_id
from ..schemas import (
    ChunkOut,
    DocumentDetail,
    DocumentOut,
    DocumentUpdate,
    Page,
    ParentChunkOut,
)
from ..services.ingestion import delete_document_artifacts
from .utils import (
    document_to_detail,
    document_to_out,
    get_kb_or_404,
    resolve_tags,
)

router = APIRouter(prefix="/documents", tags=["文档"])
logger = logging.getLogger(__name__)

ALLOWED_EXTENSIONS = {".pdf", ".md", ".markdown", ".txt"}


async def _enqueue(request: Request, document_id: str) -> None:
    pool = request.app.state.arq
    if pool is None:
        raise HTTPException(status_code=503, detail="任务队列尚未就绪")
    await pool.enqueue_job("ingest_document", document_id)


@router.get("", response_model=Page[DocumentOut])
async def list_documents(
    kb_id: str = Query(...),
    status: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=120),
    tag_ids: list[str] = Query(default=[]),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    session: AsyncSession = Depends(get_session),
) -> Page[DocumentOut]:
    await get_kb_or_404(session, kb_id)
    conditions = [Document.kb_id == kb_id]
    if status in {"queued", "processing", "ready", "failed"}:
        conditions.append(Document.status == status)
    if q:
        pattern = f"%{q}%"
        conditions.append(or_(Document.title.like(pattern), Document.filename.like(pattern)))

    if tag_ids:
        conditions.append(Document.tags.any(Tag.id.in_(tag_ids)))

    statement = (
        select(Document)
        .where(*conditions)
        .options(selectinload(Document.tags))
    )
    count_statement = select(func.count(Document.id)).where(*conditions)

    total = int(await session.scalar(count_statement) or 0)
    rows = (
        await session.execute(
            statement.order_by(Document.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().unique().all()
    return Page(
        items=[document_to_out(doc) for doc in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("", response_model=DocumentOut, status_code=201)
async def upload_document(
    request: Request,
    kb_id: str = Form(...),
    file: UploadFile = File(...),
    tag_ids: list[str] = Form(default=[]),
    session: AsyncSession = Depends(get_session),
) -> DocumentOut:
    await get_kb_or_404(session, kb_id)
    filename = file.filename or "document"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=415,
            detail="仅支持 PDF、Markdown(.md/.markdown) 和 TXT 文件",
        )
    data = await file.read(settings.max_upload_bytes + 1)
    if not data:
        raise HTTPException(status_code=400, detail="文件为空")
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"文件超过 {settings.max_upload_mb}MB 限制",
        )
    tags = await resolve_tags(session, kb_id, tag_ids)
    digest = hashlib.sha256(data).hexdigest()

    existing = (
        await session.execute(
            select(Document).where(Document.kb_id == kb_id, Document.sha256 == digest)
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "message": f"文件已存在：{existing.title}",
                "document_id": existing.id,
            },
        )

    document_id = new_id()
    safe_name = safe_filename(filename, fallback=f"document{ext}")
    raw_key = f"raw/{document_id}/{safe_name}"
    try:
        await object_store.put_bytes(
            raw_key,
            data,
            file.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream",
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"文件存储失败：{exc}") from exc

    document = Document(
        id=document_id,
        kb_id=kb_id,
        title=Path(filename).stem[:255] or "未命名文档",
        filename=safe_name[:255],
        file_ext=ext,
        mime_type=file.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream",
        size_bytes=len(data),
        sha256=digest,
        status="queued",
        stage="等待处理",
        progress=0,
        raw_object_key=raw_key,
        tags=tags,
    )
    session.add(document)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        await object_store.delete_prefix(f"raw/{document_id}/")
        raise HTTPException(status_code=409, detail="文件已存在") from exc

    try:
        await _enqueue(request, document_id)
    except Exception as exc:
        logger.error("Failed to enqueue document %s: %s", document_id, exc)
        document.status = "failed"
        document.stage = "排队失败"
        document.error_message = str(exc)[:2000]
        await session.commit()
    return document_to_out(document)


@router.get("/{document_id}", response_model=DocumentDetail)
async def get_document(
    document_id: str,
    session: AsyncSession = Depends(get_session),
) -> DocumentDetail:
    document = (
        await session.execute(
            select(Document)
            .where(Document.id == document_id)
            .options(selectinload(Document.tags))
        )
    ).scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    return document_to_detail(document)


@router.patch("/{document_id}", response_model=DocumentOut)
async def update_document(
    document_id: str,
    payload: DocumentUpdate,
    session: AsyncSession = Depends(get_session),
) -> DocumentOut:
    document = (
        await session.execute(
            select(Document)
            .where(Document.id == document_id)
            .options(selectinload(Document.tags))
        )
    ).scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    provided = payload.model_fields_set
    if "title" in provided and payload.title is not None:
        document.title = payload.title
    if "tag_ids" in provided and payload.tag_ids is not None:
        document.tags = await resolve_tags(
            session, document.kb_id, payload.tag_ids
        )
    await session.commit()
    return document_to_out(document)


@router.post("/{document_id}/reprocess", response_model=DocumentOut)
async def reprocess_document(
    document_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> DocumentOut:
    document = (
        await session.execute(
            select(Document)
            .where(Document.id == document_id)
            .options(selectinload(Document.tags))
        )
    ).scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    if document.status in {"queued", "processing"}:
        raise HTTPException(status_code=409, detail="文档正在处理中")
    document.status = "queued"
    document.stage = "等待重新处理"
    document.progress = 0
    document.error_message = None
    await session.commit()
    try:
        await _enqueue(request, document_id)
    except Exception as exc:
        document.status = "failed"
        document.stage = "排队失败"
        document.error_message = str(exc)[:2000]
        await session.commit()
        raise HTTPException(status_code=503, detail=f"任务排队失败：{exc}") from exc
    return document_to_out(document)


@router.delete("/{document_id}", status_code=204)
async def delete_document(
    document_id: str,
    session: AsyncSession = Depends(get_session),
) -> Response:
    document = await session.get(Document, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    try:
        await delete_document_artifacts(document_id)
    except Exception as exc:
        logger.error("Artifact cleanup failed for %s: %s", document_id, exc)
        raise HTTPException(status_code=502, detail=f"Milvus 清理失败：{exc}") from exc
    await session.delete(document)
    await session.commit()
    return Response(status_code=204)


@router.get("/{document_id}/chunks", response_model=list[ParentChunkOut])
async def list_chunks(
    document_id: str,
    session: AsyncSession = Depends(get_session),
) -> list[ParentChunkOut]:
    exists = await session.get(Document, document_id)
    if exists is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    parents = (
        await session.execute(
            select(ParentChunk)
            .where(ParentChunk.document_id == document_id)
            .options(selectinload(ParentChunk.children))
            .order_by(ParentChunk.section_index.asc())
        )
    ).scalars().unique().all()
    result: list[ParentChunkOut] = []
    for parent in parents:
        children = sorted(parent.children, key=lambda child: child.chunk_index)
        result.append(
            ParentChunkOut(
                id=parent.id,
                section_index=parent.section_index,
                heading=parent.heading,
                heading_path=parent.heading_path,
                content=parent.content,
                char_count=parent.char_count,
                children=[
                    ChunkOut(
                        id=child.id,
                        parent_id=child.parent_id,
                        chunk_index=child.chunk_index,
                        heading=child.heading,
                        heading_path=child.heading_path,
                        content=child.content,
                        char_count=child.char_count,
                    )
                    for child in children
                ],
            )
        )
    return result


@router.get("/{document_id}/download")
async def download_document(
    document_id: str,
    session: AsyncSession = Depends(get_session),
) -> Response:
    document = await session.get(Document, document_id)
    if document is None or not document.raw_object_key:
        raise HTTPException(status_code=404, detail="原始文件不存在")
    data = await object_store.get_bytes(document.raw_object_key)
    encoded = quote(document.filename)
    ascii_name = "".join(ch if ch.isascii() and ch.isalnum() or ch in "._-" else "_" for ch in document.filename)
    return Response(
        content=data,
        media_type=document.mime_type or "application/octet-stream",
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{encoded}"
            )
        },
    )


@router.get("/{document_id}/assets/{asset_path:path}")
async def get_asset(document_id: str, asset_path: str) -> Response:
    pure = PurePosixPath(asset_path)
    if pure.is_absolute() or ".." in pure.parts or len(pure.parts) != 1:
        raise HTTPException(status_code=400, detail="非法资源路径")
    key = f"assets/{document_id}/{pure.name}"
    try:
        data = await object_store.get_bytes(key)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="资源不存在") from exc
    media_type = mimetypes.guess_type(pure.name)[0] or "application/octet-stream"
    return Response(
        content=data,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )
