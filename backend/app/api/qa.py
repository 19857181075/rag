from __future__ import annotations

import csv
import io
import re
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..core.text import normalize_question
from ..db import get_session
from ..models import QAPair, Tag, new_id
from ..schemas import (
    Page,
    QACandidate,
    QAPairCreate,
    QAPairOut,
    QAPairUpdate,
    QATestRequest,
    QATestResponse,
)
from ..services.qa_layer import qa_layer
from .utils import get_kb_or_404, qa_to_out, resolve_tags

router = APIRouter(prefix="/qa", tags=["QA 对"])

_TAG_SPLIT = re.compile(r"[;；,，|]+")
_PALETTE = ["#3d6b5e", "#e8552d", "#6b5b95", "#b08968", "#2b6cb0", "#9c4221"]


def _normalized_or_400(question: str) -> str:
    normalized = normalize_question(question)
    if not normalized:
        raise HTTPException(status_code=400, detail="问题不能为空")
    if len(normalized) > 512:
        raise HTTPException(status_code=400, detail="问题过长，请精简到 500 字以内")
    return normalized


@router.get("", response_model=Page[QAPairOut])
async def list_qa(
    kb_id: str = Query(...),
    q: str | None = Query(default=None, max_length=120),
    tag_ids: list[str] = Query(default=[]),
    enabled: bool | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    session: AsyncSession = Depends(get_session),
) -> Page[QAPairOut]:
    await get_kb_or_404(session, kb_id)
    conditions = [QAPair.kb_id == kb_id]
    if q:
        pattern = f"%{q}%"
        conditions.append(QAPair.question.like(pattern))
    if enabled is not None:
        conditions.append(QAPair.enabled.is_(enabled))
    if tag_ids:
        conditions.append(QAPair.tags.any(Tag.id.in_(tag_ids)))

    total = int(
        await session.scalar(select(func.count(QAPair.id)).where(*conditions)) or 0
    )
    rows = (
        await session.execute(
            select(QAPair)
            .where(*conditions)
            .options(selectinload(QAPair.tags))
            .order_by(QAPair.updated_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).scalars().unique().all()
    return Page(
        items=[qa_to_out(pair) for pair in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("", response_model=QAPairOut, status_code=201)
async def create_qa(
    payload: QAPairCreate,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> QAPairOut:
    await get_kb_or_404(session, payload.kb_id)
    tags = await resolve_tags(session, payload.kb_id, payload.tag_ids)
    normalized = _normalized_or_400(payload.question)
    duplicate = await session.scalar(
        select(func.count(QAPair.id)).where(
            QAPair.kb_id == payload.kb_id,
            QAPair.normalized_question == normalized,
        )
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="相同问题已存在")
    pair = QAPair(
        kb_id=payload.kb_id,
        question=payload.question,
        normalized_question=normalized,
        answer=payload.answer,
        enabled=payload.enabled,
        source="manual",
        tags=tags,
    )
    session.add(pair)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(status_code=409, detail="相同问题已存在") from exc
    await qa_layer.invalidate(request.app.state.redis, payload.kb_id)
    return qa_to_out(pair)


@router.patch("/{qa_id}", response_model=QAPairOut)
async def update_qa(
    qa_id: str,
    payload: QAPairUpdate,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> QAPairOut:
    pair = (
        await session.execute(
            select(QAPair)
            .where(QAPair.id == qa_id)
            .options(selectinload(QAPair.tags))
        )
    ).scalar_one_or_none()
    if pair is None:
        raise HTTPException(status_code=404, detail="问答对不存在")
    provided = payload.model_fields_set
    if "question" in provided and payload.question is not None:
        normalized = _normalized_or_400(payload.question)
        duplicate = await session.scalar(
            select(func.count(QAPair.id)).where(
                QAPair.kb_id == pair.kb_id,
                QAPair.normalized_question == normalized,
                QAPair.id != pair.id,
            )
        )
        if duplicate:
            raise HTTPException(status_code=409, detail="相同问题已存在")
        pair.question = payload.question
        pair.normalized_question = normalized
    if "answer" in provided and payload.answer is not None:
        pair.answer = payload.answer
    if "enabled" in provided and payload.enabled is not None:
        pair.enabled = payload.enabled
    if "tag_ids" in provided and payload.tag_ids is not None:
        pair.tags = await resolve_tags(session, pair.kb_id, payload.tag_ids)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(status_code=409, detail="相同问题已存在") from exc
    await qa_layer.invalidate(request.app.state.redis, pair.kb_id)
    return qa_to_out(pair)


@router.delete("/{qa_id}", status_code=204)
async def delete_qa(
    qa_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> Response:
    pair = await session.get(QAPair, qa_id)
    if pair is None:
        raise HTTPException(status_code=404, detail="问答对不存在")
    kb_id = pair.kb_id
    await session.delete(pair)
    await session.commit()
    await qa_layer.invalidate(request.app.state.redis, kb_id)
    return Response(status_code=204)


@router.post("/test", response_model=QATestResponse)
async def test_qa(
    payload: QATestRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> QATestResponse:
    await get_kb_or_404(session, payload.kb_id)
    result = await qa_layer.lookup(
        session,
        request.app.state.redis,
        payload.kb_id,
        payload.query,
        payload.tag_ids,
    )
    return QATestResponse(
        route=result.route,
        confidence=round(result.confidence, 6),
        matched_question=result.matched_question,
        answer=result.answer,
        qa_id=result.qa_id,
        candidates=[QACandidate(**candidate) for candidate in result.candidates],
        elapsed_ms=round(result.elapsed_ms, 2),
        diagnostics=result.diagnostics,
    )


@router.post("/import")
async def import_qa(
    request: Request,
    kb_id: str,
    file: UploadFile = File(...),
    session: AsyncSession = Depends(get_session),
) -> dict:
    await get_kb_or_404(session, kb_id)
    raw = await file.read(5 * 1024 * 1024 + 1)
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="CSV 文件不能超过 5MB")
    text = _decode_csv(raw)
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="CSV 缺少表头")

    def find_col(*names: str) -> str | None:
        mapping = {str(name).strip().lower(): name for name in reader.fieldnames}
        for name in names:
            if name in mapping:
                return mapping[name]
        return None

    question_col = find_col("question", "问题")
    answer_col = find_col("answer", "答案")
    tags_col = find_col("tags", "标签")
    enabled_col = find_col("enabled", "启用")
    if not question_col or not answer_col:
        raise HTTPException(
            status_code=400,
            detail="CSV 必须包含 question/问题 与 answer/答案 两列",
        )

    existing_normalized = set(
        (
            await session.execute(
                select(QAPair.normalized_question).where(QAPair.kb_id == kb_id)
            )
        ).scalars().all()
    )
    existing_tags = (
        await session.execute(select(Tag).where(Tag.kb_id == kb_id))
    ).scalars().all()
    tag_map = {tag.name.casefold(): tag for tag in existing_tags}
    created_tags = 0
    imported = 0
    skipped = 0
    errors: list[str] = []
    rows = list(reader)
    if len(rows) > 2000:
        raise HTTPException(status_code=400, detail="单次最多导入 2000 行")

    for line_no, row in enumerate(rows, start=2):
        question = (row.get(question_col) or "").strip()
        answer = (row.get(answer_col) or "").strip()
        if not question and not answer:
            continue
        if not question or not answer:
            skipped += 1
            errors.append(f"第 {line_no} 行：问题或答案为空")
            continue
        try:
            normalized = _normalized_or_400(question)
        except HTTPException as exc:
            skipped += 1
            errors.append(f"第 {line_no} 行：{exc.detail}")
            continue
        if normalized in existing_normalized:
            skipped += 1
            errors.append(f"第 {line_no} 行：问题已存在")
            continue

        tags: list[Tag] = []
        if tags_col:
            raw_tags = _TAG_SPLIT.split((row.get(tags_col) or "").strip())
            for name in raw_tags:
                name = name.strip()
                if not name:
                    continue
                key = name.casefold()
                tag = tag_map.get(key)
                if tag is None:
                    tag = Tag(
                        id=new_id(),
                        kb_id=kb_id,
                        name=name[:60],
                        color=_PALETTE[created_tags % len(_PALETTE)],
                    )
                    session.add(tag)
                    tag_map[key] = tag
                    created_tags += 1
                if tag not in tags:
                    tags.append(tag)

        session.add(
            QAPair(
                kb_id=kb_id,
                question=question,
                normalized_question=normalized,
                answer=answer,
                enabled=(
                    _parse_enabled(row.get(enabled_col)) if enabled_col else True
                ),
                source="import",
                tags=tags,
            )
        )
        existing_normalized.add(normalized)
        imported += 1

    await session.commit()
    await qa_layer.invalidate(request.app.state.redis, kb_id)
    return {
        "imported": imported,
        "skipped": skipped,
        "created_tags": created_tags,
        "errors": errors[:30],
    }


@router.get("/export")
async def export_qa(
    kb_id: str = Query(...),
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    await get_kb_or_404(session, kb_id)
    rows = (
        await session.execute(
            select(QAPair)
            .where(QAPair.kb_id == kb_id)
            .options(selectinload(QAPair.tags))
            .order_by(QAPair.created_at.asc())
        )
    ).scalars().unique().all()
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["question", "answer", "tags", "enabled", "hit_count"])
    for pair in rows:
        writer.writerow(
            [
                pair.question,
                pair.answer,
                ";".join(tag.name for tag in pair.tags),
                "true" if pair.enabled else "false",
                pair.hit_count,
            ]
        )
    content = "\ufeff" + buffer.getvalue()
    filename = quote("qa_pairs.csv")
    return StreamingResponse(
        iter([content.encode("utf-8")]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
    )


def _decode_csv(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _parse_enabled(value: str | None) -> bool:
    if not value or not value.strip():
        return True
    return value.strip().casefold() not in {
        "false",
        "0",
        "no",
        "n",
        "off",
        "否",
        "停用",
        "禁用",
    }
