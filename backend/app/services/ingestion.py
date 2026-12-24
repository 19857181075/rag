from __future__ import annotations

import asyncio
import hashlib
import logging
import mimetypes
from datetime import datetime, timezone
from urllib.parse import quote

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..clients.embeddings import model_client
from ..clients.object_store import object_store
from ..clients.parser import ParserError, parser_service
from ..clients.vector_store import VectorRecord, vector_store
from ..config import settings
from ..core.chunking import DocumentChunker
from ..core.text import normalize_markdown, rewrite_markdown_images, safe_filename
from ..db import SessionLocal
from ..models import Chunk, Document, ParentChunk, new_id

logger = logging.getLogger(__name__)


async def _update_document(document_id: str, **values) -> None:
    async with SessionLocal() as session:
        await session.execute(
            update(Document).where(Document.id == document_id).values(**values)
        )
        await session.commit()


async def set_queued(document_id: str) -> None:
    await _update_document(
        document_id,
        status="queued",
        stage="等待处理",
        progress=0,
        error_message=None,
    )


async def process_document(document_id: str) -> None:
    """Full ingestion pipeline. Runs in the arq worker process."""
    chunker = DocumentChunker(
        parent_size=settings.parent_chunk_size,
        parent_overlap=settings.parent_chunk_overlap,
        child_size=settings.child_chunk_size,
        child_overlap=settings.child_chunk_overlap,
        min_chars=settings.min_chunk_chars,
    )
    inserted_vectors = False
    try:
        async with SessionLocal() as session:
            document = await session.get(Document, document_id)
            if document is None:
                return
            if not document.raw_object_key:
                raise RuntimeError("原始文件不存在，无法处理")
            raw_key = document.raw_object_key
            filename = document.filename
            kb_id = document.kb_id
            title = document.title

        await _update_document(
            document_id,
            status="processing",
            stage="读取原始文件",
            progress=5,
            error_message=None,
        )
        raw_bytes = await object_store.get_bytes(raw_key)

        await _update_document(document_id, stage="解析文档", progress=12)
        parsed = await parser_service.parse(filename, raw_bytes)
        markdown = normalize_markdown(parsed.markdown)
        if not markdown:
            raise ParserError("文档解析后没有可用文本")
        if parsed.parser == "pymupdf" and len(markdown) < 80:
            raise ParserError(
                "PDF 文本过少，可能是扫描件。请启动 MinerU 服务并使用 OCR 解析。"
            )

        await _update_document(document_id, stage="保存 Markdown 与图片", progress=24)
        markdown = await _store_assets_and_rewrite(document_id, markdown, parsed.assets)
        md_key = f"markdown/{document_id}.md"
        await object_store.put_bytes(md_key, markdown.encode("utf-8"), "text/markdown")

        await _update_document(document_id, stage="切分父子文档块", progress=32)
        result = chunker.split(markdown)
        if not result.parents:
            raise RuntimeError("文档切分后没有得到任何内容")
        if result.child_count == 0:
            raise RuntimeError("文档切分后没有得到子块，请检查文档内容")

        async with SessionLocal() as session:
            await session.execute(delete(Chunk).where(Chunk.document_id == document_id))
            await session.execute(
                delete(ParentChunk).where(ParentChunk.document_id == document_id)
            )
            parent_rows: list[ParentChunk] = []
            child_rows: list[Chunk] = []
            for parent_spec in result.parents:
                parent = ParentChunk(
                    id=new_id(),
                    document_id=document_id,
                    kb_id=kb_id,
                    section_index=parent_spec.section_index,
                    heading=parent_spec.heading,
                    heading_path=parent_spec.heading_path,
                    content=parent_spec.content,
                    char_count=parent_spec.char_count,
                )
                parent_rows.append(parent)
                for child_spec in parent_spec.children:
                    child_rows.append(
                        Chunk(
                            id=new_id(),
                            parent_id=parent.id,
                            document_id=document_id,
                            kb_id=kb_id,
                            chunk_index=child_spec.chunk_index,
                            heading=child_spec.heading,
                            heading_path=child_spec.heading_path,
                            content=child_spec.content,
                            char_count=child_spec.char_count,
                        )
                    )
            session.add_all(parent_rows)
            session.add_all(child_rows)
            await session.commit()
            child_payloads = [
                {
                    "id": child.id,
                    "parent_id": child.parent_id,
                    "content": child.content,
                }
                for child in child_rows
            ]

            await session.execute(
                update(Document)
                .where(Document.id == document_id)
                .values(
                    markdown_object_key=md_key,
                    markdown_text=markdown,
                    parser=parsed.parser,
                    page_count=parsed.page_count,
                    char_count=result.total_chars,
                    parent_count=len(result.parents),
                    chunk_count=len(child_payloads),
                    stage="清理旧向量",
                    progress=40,
                )
            )
            await session.commit()

        await vector_store.delete_document(document_id)
        await _update_document(document_id, stage="生成 BGE-M3 向量", progress=42)

        total = len(child_payloads)
        batch_size = max(1, settings.embedding_batch_size)
        processed = 0
        last_progress = 42
        for offset in range(0, total, batch_size):
            batch = child_payloads[offset : offset + batch_size]
            embeddings = await model_client.embed(
                [item["content"] for item in batch],
                max_length=settings.embedding_max_length,
            )
            records = [
                VectorRecord(
                    id=item["id"],
                    kb_id=kb_id,
                    doc_id=document_id,
                    parent_id=item["parent_id"],
                    dense=embeddings.dense[index],
                    sparse=embeddings.sparse[index],
                )
                for index, item in enumerate(batch)
            ]
            await vector_store.upsert(records)
            inserted_vectors = True
            processed += len(batch)
            progress = 42 + int(52 * processed / total)
            if progress >= last_progress + 3 or processed == total:
                last_progress = progress
                await _update_document(
                    document_id,
                    stage=f"写入 Milvus（{processed}/{total}）",
                    progress=min(progress, 94),
                )

        await _update_document(
            document_id,
            status="ready",
            stage="已完成",
            progress=100,
            error_message=None,
            indexed_at=datetime.now(timezone.utc),
        )
        logger.info(
            "Document %s indexed: %s parents, %s children, parser=%s, title=%s",
            document_id,
            len(result.parents),
            total,
            parsed.parser,
            title,
        )
    except asyncio.CancelledError:
        await _update_document(
            document_id,
            status="failed",
            stage="处理被中断",
            error_message="任务被中断，请重新处理",
        )
        raise
    except Exception as exc:
        logger.exception("Document ingestion failed: %s", document_id)
        if inserted_vectors:
            try:
                await vector_store.delete_document(document_id)
            except Exception:
                logger.warning("Failed to clean partial vectors for %s", document_id)
        await _update_document(
            document_id,
            status="failed",
            stage="处理失败",
            error_message=str(exc)[:2000],
        )


async def _store_assets_and_rewrite(
    document_id: str,
    markdown: str,
    assets: dict[str, bytes],
) -> str:
    if not assets:
        return markdown
    await object_store.delete_prefix(f"assets/{document_id}/")
    uploaded_by_hash: dict[str, str] = {}
    url_map: dict[str, str] = {}
    count = 0
    for alias, content in assets.items():
        if not content:
            continue
        if len(content) > 40 * 1024 * 1024:
            continue
        digest = hashlib.sha1(content).hexdigest()
        url = uploaded_by_hash.get(digest)
        if url is None:
            safe_name = safe_filename(alias, fallback="asset.bin")
            asset_name = f"{digest[:12]}_{safe_name}"
            key = f"assets/{document_id}/{asset_name}"
            content_type = mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
            await object_store.put_bytes(key, content, content_type)
            url = f"{settings.api_prefix}/documents/{document_id}/assets/{quote(asset_name)}"
            uploaded_by_hash[digest] = url
            count += 1
            if count > 200:
                break
        url_map[alias] = url
        url_map[alias.lstrip("./")] = url
    return rewrite_markdown_images(markdown, url_map)


async def delete_document_artifacts(document_id: str) -> None:
    await vector_store.delete_document(document_id)
    await object_store.delete_prefix(f"raw/{document_id}/")
    await object_store.delete_prefix(f"assets/{document_id}/")
    try:
        await object_store.delete_prefix(f"markdown/{document_id}.md")
    except Exception:
        logger.warning("Failed to remove markdown object for %s", document_id)


async def reset_for_reprocess(document_id: str) -> None:
    await _update_document(
        document_id,
        status="queued",
        stage="等待重新处理",
        progress=0,
        error_message=None,
    )


async def ensure_ready_parents(session: AsyncSession, document_id: str) -> int:
    rows = (
        await session.execute(
            select(ParentChunk.id).where(ParentChunk.document_id == document_id)
        )
    ).scalars().all()
    return len(rows)
