export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  color: string;
  icon: string;
  document_count: number;
  ready_document_count: number;
  chunk_count: number;
  qa_count: number;
  tag_count: number;
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: string;
  kb_id: string;
  name: string;
  color: string;
  description: string;
  created_at: string;
  usage_count: number;
  document_count: number;
  qa_count: number;
}

export type DocumentStatus = "queued" | "processing" | "ready" | "failed";

export interface DocumentItem {
  id: string;
  kb_id: string;
  title: string;
  filename: string;
  file_ext: string;
  mime_type: string;
  size_bytes: number;
  status: DocumentStatus;
  stage: string;
  progress: number;
  error_message: string | null;
  page_count: number;
  char_count: number;
  parent_count: number;
  chunk_count: number;
  parser: string | null;
  tags: Tag[];
  created_at: string;
  updated_at: string;
  indexed_at: string | null;
}

export interface DocumentDetail extends DocumentItem {
  markdown_text: string | null;
  sha256: string;
  markdown_available: boolean;
  raw_available: boolean;
}

export interface Chunk {
  id: string;
  parent_id: string | null;
  chunk_index: number;
  heading: string;
  heading_path: string;
  content: string;
  char_count: number;
}

export interface ParentChunk {
  id: string;
  section_index: number;
  heading: string;
  heading_path: string;
  content: string;
  char_count: number;
  children: Chunk[];
}

export interface QAPair {
  id: string;
  kb_id: string;
  question: string;
  answer: string;
  enabled: boolean;
  source: string;
  hit_count: number;
  last_hit_at: string | null;
  tags: Tag[];
  created_at: string;
  updated_at: string;
}

export interface QACandidate {
  id: string;
  question: string;
  score: number;
  softmax: number;
  token_overlap: number;
}

export type QARoute = "exact" | "fuzzy_bm25" | "miss";

export interface QATestResult {
  route: QARoute;
  confidence: number;
  matched_question: string | null;
  answer: string | null;
  qa_id: string | null;
  candidates: QACandidate[];
  elapsed_ms: number;
  diagnostics: Record<string, unknown>;
}

export interface QAPayload {
  route: QARoute;
  confidence: number;
  matched_question: string | null;
  qa_id: string | null;
  candidates?: QACandidate[];
  elapsed_ms?: number;
  diagnostics?: Record<string, unknown>;
  answer?: string | null;
}

export interface Session {
  id: string;
  kb_id: string;
  title: string;
  message_count: number;
  created_at: string;
  updated_at: string;
  preview: string | null;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  meta: ChatMessageMeta | null;
  created_at: string;
  pending?: boolean;
}

export interface SessionDetail {
  session: Session;
  messages: ChatMessage[];
}

export interface Citation {
  index: number;
  chunk_id: string;
  parent_id: string;
  document_id: string;
  document_title: string;
  heading_path: string;
  content: string;
  score: number;
  query_variant: string;
  rank?: number;
  rrf_score?: number;
}

export interface ChatMessageMeta {
  route?: "rag" | "exact" | "fuzzy_bm25" | string;
  confidence?: number;
  qa?: QAPayload | null;
  citations?: Citation[];
  trace?: RetrievalTrace | null;
  llm_configured?: boolean;
  model?: string | null;
  tag_ids?: string[];
  kb_id?: string;
}

export interface QueryVariant {
  label: string;
  text: string;
  kind: "original" | "hypothetical" | "sub_query" | string;
  weight: number;
}

export interface RetrievalCandidate {
  rank: number;
  parent_id: string;
  document_title: string;
  heading_path: string;
  preview: string;
  rrf_score: number;
  best_variant: string;
  variants: string[];
  rerank_score: number | null;
  accepted: boolean;
}

export interface RetrievalTrace {
  queries?: QueryVariant[];
  planner?: {
    used?: boolean;
    hypothetical?: number;
    sub_queries?: number;
    llm_ms?: number;
  };
  tag_filter?: { tag_ids: string[]; document_count: number | null };
  vector_hits?: number;
  fused_parent_count?: number;
  candidates?: RetrievalCandidate[];
  rerank_enabled?: boolean;
  rerank_applied?: boolean;
  rerank_threshold?: number;
  accepted?: number;
  fallback_reason?: string;
  weights?: Record<string, number>;
  timings?: Record<string, number>;
  qa?: QAPayload;
}

export interface RetrievalSource {
  chunk_id: string;
  parent_id: string;
  document_id: string;
  document_title: string;
  heading_path: string;
  content: string;
  score: number;
  rrf_score?: number;
  query_variant?: string;
  rank?: number;
}

export interface RetrievalInspection {
  kb_id: string;
  query: string;
  tag_ids: string[];
  qa: QAPayload | null;
  retrieval: {
    queries: QueryVariant[];
    sources: RetrievalSource[];
    source_count: number;
    rerank_applied: boolean;
    trace: RetrievalTrace;
  } | null;
  retrieval_error: string | null;
  elapsed_ms: number;
}

export type HealthStatus = "ok" | "degraded" | "down" | "disabled";

export interface HealthComponent {
  name: string;
  status: HealthStatus;
  detail: string;
  latency_ms: number | null;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  app_name: string;
  version: string;
  environment: string;
  components: HealthComponent[];
  timestamp: string;
}

export interface PublicConfig {
  app_name: string;
  version: string;
  environment: string;
  llm_configured: boolean;
  llm_model: string | null;
  rerank_enabled: boolean;
  rerank_threshold: number;
  qa_fuzzy_threshold: number;
  rrf_k: number;
  parent_top_k: number;
  child_chunk_size: number;
  parent_chunk_size: number;
  parser_mode: string;
  milvus_collection: string;
  embedding_model: string;
  reranker_model: string;
}

export interface DashboardStats {
  kb_count: number;
  document_count: number;
  ready_document_count: number;
  processing_document_count: number;
  chunk_count: number;
  parent_count: number;
  qa_count: number;
  tag_count: number;
  session_count: number;
  message_count: number;
  storage_bytes: number;
  total_hits: number;
  route_breakdown: Record<string, number>;
  recent_documents: {
    id: string;
    title: string;
    status: DocumentStatus;
    progress: number;
    created_at: string;
  }[];
  recent_sessions: {
    id: string;
    kb_id: string;
    title: string;
    updated_at: string;
    message_count: number;
  }[];
}

export interface ImportResult {
  imported: number;
  skipped: number;
  created_tags: number;
  errors: string[];
}

export type ChatStreamEvent =
  | {
      type: "meta";
      session_id: string;
      user_message_id: string;
      title: string;
    }
  | { type: "status"; stage: string; detail: string }
  | {
      type: "route";
      route: string;
      confidence: number;
      qa: QAPayload | null;
    }
  | { type: "sources"; citations: Citation[] }
  | { type: "trace"; trace: RetrievalTrace }
  | { type: "delta"; content: string }
  | {
      type: "done";
      session_id: string;
      message_id: string | null;
      route: string;
      citations: Citation[];
      trace: RetrievalTrace;
      created_at: string;
    }
  | { type: "error"; message: string };
