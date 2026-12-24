import type {
  ChatStreamEvent,
  DashboardStats,
  DocumentDetail,
  DocumentItem,
  HealthResponse,
  ImportResult,
  KnowledgeBase,
  Page,
  ParentChunk,
  PublicConfig,
  QAPair,
  QATestResult,
  RetrievalInspection,
  Session,
  SessionDetail,
  Tag,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE || "/api/v1").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(message: string, status: number, detail: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

function detailMessage(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object") {
    const candidate = detail as Record<string, unknown>;
    if (typeof candidate.message === "string") return candidate.message;
    if (Array.isArray(detail)) {
      return detail
        .map((item) => {
          if (item && typeof item === "object" && "msg" in item) {
            return String((item as { msg: unknown }).msg);
          }
          return String(item);
        })
        .join("；");
    }
    try {
      return JSON.stringify(detail);
    } catch {
      return "请求失败";
    }
  }
  return "请求失败";
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  headers.set("Accept", "application/json");
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("无法连接后端服务，请确认容器已启动", 0, null);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const detail =
      data && typeof data === "object" && "detail" in data
        ? (data as { detail: unknown }).detail
        : data;
    throw new ApiError(
      detailMessage(detail) || `请求失败（HTTP ${response.status}）`,
      response.status,
      detail,
    );
  }
  return data as T;
}

function query(params: Record<string, string | number | boolean | undefined | null | string[]>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, item);
    } else {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

// ---------------------------------------------------------------------------
// Knowledge bases

export function listKBs(): Promise<KnowledgeBase[]> {
  return request("/kbs");
}

export function createKB(payload: {
  name: string;
  description: string;
  color: string;
  icon: string;
}): Promise<KnowledgeBase> {
  return request("/kbs", { method: "POST", body: JSON.stringify(payload) });
}

export function updateKB(
  kbId: string,
  payload: Partial<Pick<KnowledgeBase, "name" | "description" | "color" | "icon">>,
): Promise<KnowledgeBase> {
  return request(`/kbs/${kbId}`, { method: "PATCH", body: JSON.stringify(payload) });
}

export function deleteKB(kbId: string): Promise<void> {
  return request(`/kbs/${kbId}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Tags

export function listTags(kbId: string, q?: string): Promise<Tag[]> {
  return request(`/tags${query({ kb_id: kbId, q })}`);
}

export function createTag(payload: {
  kb_id: string;
  name: string;
  color: string;
  description: string;
}): Promise<Tag> {
  return request("/tags", { method: "POST", body: JSON.stringify(payload) });
}

export function updateTag(
  tagId: string,
  payload: Partial<Pick<Tag, "name" | "color" | "description">>,
): Promise<Tag> {
  return request(`/tags/${tagId}`, { method: "PATCH", body: JSON.stringify(payload) });
}

export function deleteTag(tagId: string): Promise<void> {
  return request(`/tags/${tagId}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Documents

export function listDocuments(params: {
  kb_id: string;
  status?: string;
  q?: string;
  tag_ids?: string[];
  page?: number;
  page_size?: number;
}): Promise<Page<DocumentItem>> {
  return request(`/documents${query(params)}`);
}

export function uploadDocument(
  kbId: string,
  file: File,
  tagIds: string[],
  onProgress?: (percent: number) => void,
): Promise<DocumentItem> {
  const form = new FormData();
  form.append("kb_id", kbId);
  form.append("file", file);
  for (const tagId of tagIds) form.append("tag_ids", tagId);
  if (!onProgress) {
    return request("/documents", { method: "POST", body: form });
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/documents`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new ApiError("上传失败，请检查网络连接", 0, null));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve(data as DocumentItem);
      } else {
        const detail =
          data && typeof data === "object" && "detail" in data
            ? (data as { detail: unknown }).detail
            : data;
        reject(new ApiError(detailMessage(detail), xhr.status, detail));
      }
    };
    xhr.send(form);
  });
}

export function getDocument(documentId: string): Promise<DocumentDetail> {
  return request(`/documents/${documentId}`);
}

export function updateDocument(
  documentId: string,
  payload: { title?: string; tag_ids?: string[] },
): Promise<DocumentItem> {
  return request(`/documents/${documentId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function reprocessDocument(documentId: string): Promise<DocumentItem> {
  return request(`/documents/${documentId}/reprocess`, { method: "POST" });
}

export function deleteDocument(documentId: string): Promise<void> {
  return request(`/documents/${documentId}`, { method: "DELETE" });
}

export function listChunks(documentId: string): Promise<ParentChunk[]> {
  return request(`/documents/${documentId}/chunks`);
}

export function documentDownloadUrl(documentId: string): string {
  return `${API_BASE}/documents/${documentId}/download`;
}

export function assetUrl(documentId: string, assetPath: string): string {
  const clean = assetPath.replace(/^\.?\//, "");
  return `${API_BASE}/documents/${documentId}/assets/${clean}`;
}

// ---------------------------------------------------------------------------
// QA

export function listQA(params: {
  kb_id: string;
  q?: string;
  tag_ids?: string[];
  enabled?: boolean;
  page?: number;
  page_size?: number;
}): Promise<Page<QAPair>> {
  return request(`/qa${query(params)}`);
}

export function createQA(payload: {
  kb_id: string;
  question: string;
  answer: string;
  tag_ids: string[];
  enabled: boolean;
}): Promise<QAPair> {
  return request("/qa", { method: "POST", body: JSON.stringify(payload) });
}

export function updateQA(
  qaId: string,
  payload: Partial<{
    question: string;
    answer: string;
    tag_ids: string[];
    enabled: boolean;
  }>,
): Promise<QAPair> {
  return request(`/qa/${qaId}`, { method: "PATCH", body: JSON.stringify(payload) });
}

export function deleteQA(qaId: string): Promise<void> {
  return request(`/qa/${qaId}`, { method: "DELETE" });
}

export function testQA(payload: {
  kb_id: string;
  query: string;
  tag_ids: string[];
}): Promise<QATestResult> {
  return request("/qa/test", { method: "POST", body: JSON.stringify(payload) });
}

export function importQA(kbId: string, file: File): Promise<ImportResult> {
  const form = new FormData();
  form.append("file", file);
  return request(`/qa/import?kb_id=${encodeURIComponent(kbId)}`, {
    method: "POST",
    body: form,
  });
}

export async function exportQA(kbId: string): Promise<void> {
  const response = await fetch(`${API_BASE}/qa/export?kb_id=${encodeURIComponent(kbId)}`);
  if (!response.ok) {
    let detail: unknown = null;
    try {
      const data = await response.json();
      detail = data.detail ?? data;
    } catch {
      detail = await response.text();
    }
    throw new ApiError(detailMessage(detail), response.status, detail);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "qa_pairs.csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Chat

export function listSessions(kbId: string, limit = 40): Promise<Session[]> {
  return request(`/chat/sessions${query({ kb_id: kbId, limit })}`);
}

export function createSession(kbId: string, title = "新对话"): Promise<Session> {
  return request("/chat/sessions", {
    method: "POST",
    body: JSON.stringify({ kb_id: kbId, title }),
  });
}

export function getSession(sessionId: string): Promise<SessionDetail> {
  return request(`/chat/sessions/${sessionId}`);
}

export function renameSession(sessionId: string, title: string): Promise<Session> {
  return request(`/chat/sessions/${sessionId}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export function deleteSession(sessionId: string): Promise<void> {
  return request(`/chat/sessions/${sessionId}`, { method: "DELETE" });
}

export async function streamChat(
  payload: {
    kb_id: string;
    query: string;
    session_id: string | null;
    tag_ids: string[];
  },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
      cache: "no-store",
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("无法建立问答连接，请确认后端服务正常", 0, null);
  }
  if (!response.ok) {
    let detail: unknown = null;
    try {
      const data = await response.json();
      detail = data.detail ?? data;
    } catch {
      detail = await response.text();
    }
    throw new ApiError(detailMessage(detail), response.status, detail);
  }
  if (!response.body) {
    throw new ApiError("浏览器不支持流式响应", 0, null);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const dispatch = (block: string) => {
    const dataLines = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (!dataLines.length) return;
    const raw = dataLines.join("\n").trim();
    if (!raw || raw === "[DONE]") return;
    try {
      onEvent(JSON.parse(raw) as ChatStreamEvent);
    } catch {
      // Ignore malformed keep-alive fragments.
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        dispatch(block);
        boundary = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) dispatch(buffer);
  } finally {
    reader.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Retrieval lab / stats / system

export function inspectRetrieval(payload: {
  kb_id: string;
  query: string;
  tag_ids: string[];
  include_qa: boolean;
}): Promise<RetrievalInspection> {
  return request("/retrieval/inspect", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getStats(): Promise<DashboardStats> {
  return request("/stats");
}

export function getHealth(): Promise<HealthResponse> {
  return request("/system/health");
}

export function getPublicConfig(): Promise<PublicConfig> {
  return request("/system/config");
}

export function warmupModels(): Promise<{ ok: boolean; detail: string }> {
  return request("/system/warmup", { method: "POST" });
}
