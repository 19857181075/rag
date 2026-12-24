from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration, sourced from environment variables / .env."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "雨涛知识库"
    app_version: str = "1.0.0"
    app_env: str = "development"
    api_prefix: str = "/api/v1"
    log_level: str = "INFO"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    database_url: str = (
        "mysql+asyncmy://tagrag:tagrag_change_me@mysql:3306/tagrag?charset=utf8mb4"
    )
    db_echo: bool = False
    db_pool_size: int = 10
    db_max_overflow: int = 20

    redis_url: str = "redis://redis:6379/0"

    milvus_uri: str = "http://milvus:19530"
    milvus_token: str = ""
    milvus_collection: str = "tagrag_chunks"
    milvus_dim: int = 1024
    milvus_candidate_limit: int = 40
    milvus_ef: int = 64

    minio_endpoint: str = "minio:9000"
    minio_access_key: str = "minioadmin"
    minio_secret_key: str = "minioadmin_change_me"
    minio_bucket: str = "tagrag"
    minio_secure: bool = False
    max_upload_mb: int = 50

    model_service_url: str = "http://models:8000"
    model_service_timeout: float = 180.0
    embedding_batch_size: int = 12
    embedding_max_length: int = 2048
    embedding_dim: int = 1024
    rerank_enabled: bool = True
    rerank_batch_size: int = 12

    # Any OpenAI-compatible chat completion endpoint works (DeepSeek, Qwen,
    # vLLM, Ollama, OpenAI, ...). Leave blank to use the extractive fallback.
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_temperature: float = 0.2
    llm_timeout: float = 120.0
    llm_max_tokens: int = 1600
    chat_history_messages: int = 8

    parser_mode: str = "auto"  # auto | mineru | pymupdf
    mineru_url: str = "http://mineru:8001"
    mineru_timeout: float = 1200.0
    parser_health_timeout: float = 2.0

    parent_chunk_size: int = 1600
    parent_chunk_overlap: int = 120
    child_chunk_size: int = 420
    child_chunk_overlap: int = 60
    min_chunk_chars: int = 60

    qa_exact_enabled: bool = True
    qa_fuzzy_threshold: float = 0.9
    qa_min_token_overlap: float = 0.5
    qa_min_bm25_score: float = 0.4
    qa_candidate_limit: int = 5
    qa_cache_ttl_seconds: int = 0

    query_rewrite_enabled: bool = True
    query_variant_limit: int = 6
    original_query_weight: float = 1.0
    hypothetical_question_weight: float = 0.75
    sub_query_weight: float = 0.9
    rrf_k: int = 60
    parent_top_k: int = 30
    rerank_threshold: float = 0.62
    rerank_top_n: int = 8
    rerank_max_chars: int = 1800
    context_max_chars: int = 14000
    max_tag_filter_docs: int = 500

    @property
    def cors_origin_list(self) -> list[str]:
        return [item.strip() for item in self.cors_origins.split(",") if item.strip()]

    @property
    def llm_configured(self) -> bool:
        return bool(self.llm_base_url.strip() and self.llm_model.strip())

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
