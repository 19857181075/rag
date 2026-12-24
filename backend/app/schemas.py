from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Generic, Literal, TypeVar

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    field_validator,
)


def _iso_utc(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    else:
        value = value.astimezone(timezone.utc)
    return value.isoformat().replace("+00:00", "Z")


UTCDateTime = Annotated[datetime, PlainSerializer(_iso_utc, return_type=str)]

T = TypeVar("T")


class APIModel(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


class HealthComponent(BaseModel):
    name: str
    status: Literal["ok", "degraded", "down", "disabled"]
    detail: str = ""
    latency_ms: float | None = None


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    app_name: str
    version: str
    environment: str
    components: list[HealthComponent]
    timestamp: UTCDateTime


# ---------------------------------------------------------------------------
# Knowledge bases


class KnowledgeBaseCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    color: str = "#e8552d"
    icon: str = "layers"

    @field_validator("name", "description")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()

    @field_validator("color")
    @classmethod
    def _color(cls, value: str) -> str:
        return _validate_color(value)


class KnowledgeBaseUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    color: str | None = None
    icon: str | None = None

    @field_validator("name", "description")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value

    @field_validator("color")
    @classmethod
    def _color(cls, value: str | None) -> str | None:
        return _validate_color(value) if value else value


class KnowledgeBaseOut(APIModel):
    id: str
    name: str
    description: str
    color: str
    icon: str
    document_count: int = 0
    ready_document_count: int = 0
    chunk_count: int = 0
    qa_count: int = 0
    tag_count: int = 0
    created_at: UTCDateTime
    updated_at: UTCDateTime


# ---------------------------------------------------------------------------
# Tags


def _validate_color(value: str) -> str:
    value = value.strip()
    if len(value) != 7 or not value.startswith("#"):
        raise ValueError("颜色必须为 #RRGGBB 格式")
    try:
        int(value[1:], 16)
    except ValueError as exc:
        raise ValueError("颜色必须为 #RRGGBB 格式") from exc
    return value.lower()


class TagCreate(BaseModel):
    kb_id: str
    name: str = Field(min_length=1, max_length=60)
    color: str = "#3d6b5e"
    description: str = Field(default="", max_length=500)

    @field_validator("name", "description")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()

    @field_validator("color")
    @classmethod
    def _color(cls, value: str) -> str:
        return _validate_color(value)


class TagUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    color: str | None = None
    description: str | None = Field(default=None, max_length=500)

    @field_validator("name", "description")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value

    @field_validator("color")
    @classmethod
    def _color(cls, value: str | None) -> str | None:
        return _validate_color(value) if value else value


class TagOut(APIModel):
    id: str
    kb_id: str
    name: str
    color: str
    description: str
    created_at: UTCDateTime
    usage_count: int = 0
    document_count: int = 0
    qa_count: int = 0


# ---------------------------------------------------------------------------
# Documents / chunks


class DocumentOut(APIModel):
    id: str
    kb_id: str
    title: str
    filename: str
    file_ext: str
    mime_type: str
    size_bytes: int
    status: str
    stage: str
    progress: int
    error_message: str | None = None
    page_count: int = 0
    char_count: int = 0
    parent_count: int = 0
    chunk_count: int = 0
    parser: str | None = None
    tags: list[TagOut] = []
    created_at: UTCDateTime
    updated_at: UTCDateTime
    indexed_at: UTCDateTime | None = None


class DocumentDetail(DocumentOut):
    markdown_text: str | None = None
    sha256: str
    markdown_available: bool = False
    raw_available: bool = False


class DocumentUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    tag_ids: list[str] | None = None

    @field_validator("title")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value


class ChunkOut(APIModel):
    id: str
    parent_id: str | None = None
    chunk_index: int
    heading: str
    heading_path: str
    content: str
    char_count: int


class ParentChunkOut(APIModel):
    id: str
    section_index: int
    heading: str
    heading_path: str
    content: str
    char_count: int
    children: list[ChunkOut] = []


# ---------------------------------------------------------------------------
# QA


class QAPairCreate(BaseModel):
    kb_id: str
    question: str = Field(min_length=1, max_length=2000)
    answer: str = Field(min_length=1, max_length=20000)
    tag_ids: list[str] = []
    enabled: bool = True

    @field_validator("question", "answer")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()


class QAPairUpdate(BaseModel):
    question: str | None = Field(default=None, min_length=1, max_length=2000)
    answer: str | None = Field(default=None, min_length=1, max_length=20000)
    tag_ids: list[str] | None = None
    enabled: bool | None = None

    @field_validator("question", "answer")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value


class QAPairOut(APIModel):
    id: str
    kb_id: str
    question: str
    answer: str
    enabled: bool
    source: str
    hit_count: int
    last_hit_at: UTCDateTime | None = None
    tags: list[TagOut] = []
    created_at: UTCDateTime
    updated_at: UTCDateTime


class QATestRequest(BaseModel):
    kb_id: str
    query: str = Field(min_length=1, max_length=2000)
    tag_ids: list[str] = []


class QACandidate(BaseModel):
    id: str
    question: str
    score: float
    softmax: float
    token_overlap: float


class QATestResponse(BaseModel):
    route: Literal["exact", "fuzzy_bm25", "miss"]
    confidence: float = 0.0
    matched_question: str | None = None
    answer: str | None = None
    qa_id: str | None = None
    candidates: list[QACandidate] = []
    elapsed_ms: float
    diagnostics: dict = {}


# ---------------------------------------------------------------------------
# Chat


class SessionCreate(BaseModel):
    kb_id: str
    title: str = Field(default="新对话", max_length=180)


class SessionUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=180)


class SessionOut(APIModel):
    id: str
    kb_id: str
    title: str
    message_count: int
    created_at: UTCDateTime
    updated_at: UTCDateTime
    preview: str | None = None


class MessageOut(APIModel):
    id: str
    session_id: str
    role: str
    content: str
    meta: dict | None = None
    created_at: UTCDateTime


class SessionDetail(BaseModel):
    session: SessionOut
    messages: list[MessageOut]


class Citation(BaseModel):
    index: int
    chunk_id: str
    parent_id: str
    document_id: str
    document_title: str
    heading_path: str
    content: str
    score: float
    query_variant: str = "original"


class ChatRequest(BaseModel):
    kb_id: str
    query: str = Field(min_length=1, max_length=4000)
    session_id: str | None = None
    tag_ids: list[str] = []
    stream: bool = True


class RetrievalInspectRequest(BaseModel):
    kb_id: str
    query: str = Field(min_length=1, max_length=2000)
    tag_ids: list[str] = []
    include_qa: bool = True


# ---------------------------------------------------------------------------
# Stats / system


class RecentDocument(BaseModel):
    id: str
    title: str
    status: str
    progress: int
    created_at: UTCDateTime


class RecentSession(BaseModel):
    id: str
    kb_id: str
    title: str
    updated_at: UTCDateTime
    message_count: int


class DashboardStats(BaseModel):
    kb_count: int
    document_count: int
    ready_document_count: int
    processing_document_count: int
    chunk_count: int
    parent_count: int
    qa_count: int
    tag_count: int
    session_count: int
    message_count: int
    storage_bytes: int
    total_hits: int
    route_breakdown: dict[str, int]
    recent_documents: list[RecentDocument]
    recent_sessions: list[RecentSession]


class PublicConfig(BaseModel):
    app_name: str
    version: str
    environment: str
    llm_configured: bool
    llm_model: str | None
    rerank_enabled: bool
    rerank_threshold: float
    qa_fuzzy_threshold: float
    rrf_k: int
    parent_top_k: int
    child_chunk_size: int
    parent_chunk_size: int
    parser_mode: str
    milvus_collection: str
    embedding_model: str = "BAAI/bge-m3"
    reranker_model: str = "BAAI/bge-reranker-v2-m3"


class WarmupResponse(BaseModel):
    ok: bool
    detail: str
