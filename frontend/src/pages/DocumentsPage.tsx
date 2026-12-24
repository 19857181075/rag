import { useEffect, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ApiError,
  deleteDocument,
  listDocuments,
  reprocessDocument,
  uploadDocument,
} from "../api/client";
import type { DocumentItem, DocumentStatus, Page } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { StatusBadge } from "../components/Badge";
import { Icon } from "../components/Icons";
import { Modal } from "../components/Modal";
import { TagPill, TagSelector } from "../components/TagPill";
import {
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  Pagination,
  Spinner,
} from "../components/Ui";
import {
  formatBytes,
  formatRelative,
  PARSER_LABELS,
  truncate,
} from "../lib/format";
import { useApp } from "../state/AppContext";
import { useToast } from "../state/ToastContext";

const STATUS_TABS: { value: string; label: string }[] = [
  { value: "", label: "全部" },
  { value: "ready", label: "已就绪" },
  { value: "processing", label: "解析中" },
  { value: "queued", label: "排队中" },
  { value: "failed", label: "失败" },
];

export function DocumentsPage() {
  const { selectedKb, selectedKbId, tags, refreshKBs, refreshTags } = useApp();
  const navigate = useNavigate();
  const toast = useToast();
  const [data, setData] = useState<Page<DocumentItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DocumentItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [reprocessing, setReprocessing] = useState<string | null>(null);
  const pageSize = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = (showLoading = false) => {
    if (!selectedKbId) {
      setLoading(false);
      return;
    }
    if (showLoading) setLoading(true);
    listDocuments({
      kb_id: selectedKbId,
      status: status || undefined,
      q: debouncedSearch || undefined,
      tag_ids: tagIds,
      page,
      page_size: pageSize,
    })
      .then((result) => {
        setData(result);
        setError(null);
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setPage(1);
    setTagIds([]);
  }, [selectedKbId]);

  useEffect(() => {
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKbId, status, debouncedSearch, tagIds, page]);

  const hasActiveJobs = Boolean(
    data?.items.some((item) => item.status === "queued" || item.status === "processing"),
  );
  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => load(false), 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActiveJobs, selectedKbId, status, debouncedSearch, tagIds, page]);

  const toggleTag = (tagId: string) => {
    setPage(1);
    setTagIds((current) =>
      current.includes(tagId)
        ? current.filter((id) => id !== tagId)
        : [...current, tagId],
    );
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteDocument(deleteTarget.id);
      toast.success("文档已删除");
      setDeleteTarget(null);
      load(false);
      refreshKBs().catch(() => undefined);
      refreshTags().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const reprocess = async (document: DocumentItem) => {
    setReprocessing(document.id);
    try {
      await reprocessDocument(document.id);
      toast.success("已重新加入解析队列");
      load(false);
      refreshKBs().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setReprocessing(null);
    }
  };

  if (!selectedKb) {
    return (
      <div className="page">
        <PageHeader
          eyebrow="知识资产 · Documents"
          title="文档库"
          description="PDF 经 MinerU 转为 Markdown，再切片、生成稠密与稀疏向量。"
        />
        <EmptyState
          icon="knowledge"
          title="请选择或创建知识库"
          description="文档必须归属一个知识库；标签也以知识库为边界。"
          action={
            <Link to="/knowledge-bases" className="btn btn-primary">
              管理知识库
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow="知识资产 · Documents"
        title="文档库"
        description={`「${selectedKb.name}」中的原始资料、解析结果与切片。标签修改即时影响检索范围，无需重建向量。`}
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setUploadOpen(true)}
          >
            <Icon name="upload" size={17} /> 上传文档
          </button>
        }
      />

      <div className="filter-bar">
        <div className="search-box">
          <Icon name="search" size={16} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索标题或文件名…"
            aria-label="搜索文档"
          />
          {search ? (
            <button
              type="button"
              className="icon-button icon-button-xs"
              onClick={() => setSearch("")}
              aria-label="清空搜索"
            >
              <Icon name="close" size={13} />
            </button>
          ) : null}
        </div>
        <div className="status-tabs">
          {STATUS_TABS.map((tab) => (
            <button
              type="button"
              key={tab.value}
              className={status === tab.value ? "is-active" : ""}
              onClick={() => {
                setStatus(tab.value);
                setPage(1);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`filter-toggle ${tagFilterOpen || tagIds.length ? "is-active" : ""}`}
          onClick={() => setTagFilterOpen((open) => !open)}
        >
          <Icon name="filter" size={15} />
          标签{tagIds.length ? ` · ${tagIds.length}` : ""}
        </button>
      </div>

      {tagFilterOpen ? (
        <div className="filter-panel">
          <div className="filter-panel-head">
            <span>按标签筛选（任一匹配）</span>
            {tagIds.length ? (
              <button type="button" className="text-button" onClick={() => setTagIds([])}>
                清空
              </button>
            ) : null}
          </div>
          {tags.length ? (
            <div className="tag-selector-list">
              {tags.map((tag) => (
                <TagPill
                  key={tag.id}
                  tag={tag}
                  active={tagIds.includes(tag.id)}
                  onClick={() => toggleTag(tag.id)}
                  showCount
                  small
                />
              ))}
            </div>
          ) : (
            <p className="field-hint">
              还没有标签。<Link to="/tags">前往标签体系创建</Link>
            </p>
          )}
        </div>
      ) : null}

      {activeSelectedTags(tagIds, tags).length ? (
        <div className="active-filter-chips">
          <span>当前筛选：</span>
          {activeSelectedTags(tagIds, tags).map((tag) => (
            <TagPill key={tag.id} tag={tag} small onRemove={() => toggleTag(tag.id)} />
          ))}
        </div>
      ) : null}

      {error ? <ErrorBlock message={error} onRetry={() => load(true)} /> : null}
      {loading && !data ? <LoadingBlock text="正在读取文档…" /> : null}

      {data ? (
        <div className="panel table-panel">
          <div className="table-scroll">
            <table className="data-table document-table">
              <thead>
                <tr>
                  <th>文档</th>
                  <th>标签</th>
                  <th>状态</th>
                  <th>结构</th>
                  <th>解析器</th>
                  <th>更新时间</th>
                  <th className="align-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((document) => (
                  <tr key={document.id}>
                    <td>
                      <button
                        type="button"
                        className="doc-title-cell"
                        onClick={() => navigate(`/documents/${document.id}`)}
                      >
                        <span className="file-badge">
                          {document.file_ext.replace(".", "").toUpperCase() || "FILE"}
                        </span>
                        <span>
                          <strong>{document.title}</strong>
                          <small>
                            {formatBytes(document.size_bytes)}
                            {document.page_count ? ` · ${document.page_count} 页` : ""}
                          </small>
                        </span>
                      </button>
                    </td>
                    <td>
                      <div className="table-tags">
                        {document.tags.slice(0, 3).map((tag) => (
                          <TagPill tag={tag} key={tag.id} small />
                        ))}
                        {document.tags.length > 3 ? (
                          <span className="more-tags">+{document.tags.length - 3}</span>
                        ) : null}
                        {!document.tags.length ? <span className="muted">未标注</span> : null}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={document.status} />
                      {document.status === "processing" ? (
                        <div className="mini-progress">
                          <span style={{ width: `${document.progress}%` }} />
                        </div>
                      ) : null}
                      {document.status === "failed" && document.error_message ? (
                        <span
                          className="error-hint"
                          title={document.error_message}
                        >
                          {truncate(document.error_message, 26)}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <span className="table-metric">{document.chunk_count} 子块</span>
                      <small className="table-metric-sub">
                        {document.parent_count} 父块 · {document.char_count.toLocaleString()} 字
                      </small>
                    </td>
                    <td>
                      <span className="parser-label">
                        {document.parser ? PARSER_LABELS[document.parser] ?? document.parser : "—"}
                      </span>
                    </td>
                    <td>
                      <span className="table-time">
                        {formatRelative(document.updated_at)}
                      </span>
                    </td>
                    <td>
                      <div className="row-actions">
                        <Link
                          to={`/documents/${document.id}`}
                          className="icon-button icon-button-sm"
                          title="查看详情"
                          aria-label="查看详情"
                        >
                          <Icon name="eye" size={16} />
                        </Link>
                        <button
                          type="button"
                          className="icon-button icon-button-sm"
                          title="重新处理"
                          aria-label="重新处理"
                          disabled={
                            document.status === "processing" ||
                            document.status === "queued" ||
                            reprocessing === document.id
                          }
                          onClick={() => reprocess(document)}
                        >
                          {reprocessing === document.id ? (
                            <Spinner size={14} />
                          ) : (
                            <Icon name="refresh" size={16} />
                          )}
                        </button>
                        <button
                          type="button"
                          className="icon-button icon-button-sm is-danger"
                          title="删除"
                          aria-label="删除"
                          onClick={() => setDeleteTarget(document)}
                        >
                          <Icon name="trash" size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.items.length && !loading ? (
            <EmptyState
              icon="documents"
              title={debouncedSearch || status || tagIds.length ? "没有匹配的文档" : "文档库还是空的"}
              description={
                debouncedSearch || status || tagIds.length
                  ? "调整搜索、状态或标签筛选后再试。"
                  : "支持 PDF、Markdown 和 TXT。上传后会进入解析队列，状态会实时更新。"
              }
              compact
              action={
                !debouncedSearch && !status && !tagIds.length ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setUploadOpen(true)}
                  >
                    <Icon name="upload" size={15} /> 上传文档
                  </button>
                ) : undefined
              }
            />
          ) : null}
          <Pagination
            page={data.page}
            total={data.total}
            pageSize={pageSize}
            onChange={setPage}
          />
        </div>
      ) : null}

      <UploadDialog
        open={uploadOpen}
        kbId={selectedKbId}
        tags={tags}
        onClose={() => setUploadOpen(false)}
        onUploaded={() => {
          setUploadOpen(false);
          load(false);
          refreshKBs().catch(() => undefined);
          refreshTags().catch(() => undefined);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除这份文档？"
        description={
          <>
            文档「{deleteTarget?.title}」的原文、Markdown、图片、切片和 Milvus
            向量都会删除，操作不可撤销。
          </>
        }
        confirmLabel="删除文档"
        danger
        busy={deleteBusy}
        onConfirm={submitDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function activeSelectedTags(tagIds: string[], tags: ReturnType<typeof useApp>["tags"]) {
  return tags.filter((tag) => tagIds.includes(tag.id));
}

function UploadDialog({
  open,
  kbId,
  tags,
  onClose,
  onUploaded,
}: {
  open: boolean;
  kbId: string | null;
  tags: ReturnType<typeof useApp>["tags"];
  onClose: () => void;
  onUploaded: () => void;
}) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (open) {
      setFile(null);
      setTagIds([]);
      setProgress(0);
      setError(null);
      setDuplicateId(null);
      setUploading(false);
    }
  }, [open]);

  const acceptFile = (candidate: File) => {
    const ext = candidate.name.slice(candidate.name.lastIndexOf(".")).toLowerCase();
    if (![".pdf", ".md", ".markdown", ".txt"].includes(ext)) {
      setError("仅支持 PDF、Markdown(.md/.markdown) 和 TXT 文件");
      return;
    }
    if (candidate.size > 50 * 1024 * 1024) {
      setError("文件不能超过 50MB");
      return;
    }
    setFile(candidate);
    setError(null);
    setDuplicateId(null);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files?.[0];
    if (dropped) acceptFile(dropped);
  };

  const submit = async () => {
    if (!file || !kbId) return;
    setUploading(true);
    setError(null);
    setProgress(0);
    try {
      await uploadDocument(kbId, file, tagIds, setProgress);
      toast.success("文档已入库，正在后台解析");
      onUploaded();
    } catch (reason) {
      const apiError = reason as ApiError;
      setError(apiError.message);
      if (
        apiError.detail &&
        typeof apiError.detail === "object" &&
        "document_id" in (apiError.detail as Record<string, unknown>)
      ) {
        setDuplicateId(String((apiError.detail as Record<string, unknown>).document_id));
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal
      open={open}
      title="上传文档"
      subtitle="解析完成后自动切片并写入向量库"
      onClose={onClose}
      size="lg"
      closeOnBackdrop={!uploading}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            disabled={uploading}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={submit}
            disabled={!file || uploading}
          >
            {uploading ? <Spinner size={15} /> : <Icon name="upload" size={16} />}
            {uploading ? `上传中 ${progress}%` : "开始上传"}
          </button>
        </>
      }
    >
      <div className="upload-dialog">
        <div
          className={`dropzone ${dragging ? "is-dragging" : ""} ${file ? "has-file" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") inputRef.current?.click();
          }}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".pdf,.md,.markdown,.txt"
            hidden
            onChange={(event) => {
              const picked = event.target.files?.[0];
              if (picked) acceptFile(picked);
              event.target.value = "";
            }}
          />
          {file ? (
            <>
              <span className="dropzone-icon">
                <Icon name="file" size={24} />
              </span>
              <strong>{file.name}</strong>
              <span>{formatBytes(file.size)} · 点击更换文件</span>
            </>
          ) : (
            <>
              <span className="dropzone-icon">
                <Icon name="upload" size={24} />
              </span>
              <strong>拖入文件，或点击选择</strong>
              <span>PDF / Markdown / TXT · 单文件最大 50MB</span>
            </>
          )}
        </div>

        <div className="upload-note">
          <Icon name="info" size={15} />
          <span>
            PDF 默认优先走 MinerU，不可用时自动降级到 PyMuPDF；同一知识库内按
            SHA-256 去重。
          </span>
        </div>

        <div className="field">
          <span>文档标签</span>
          <TagSelector
            tags={tags}
            selected={tagIds}
            onChange={setTagIds}
            emptyHint="暂无标签。可以先上传，再到标签页补充。"
          />
        </div>

        {uploading ? (
          <div className="upload-progress">
            <div className="upload-progress-track">
              <span style={{ width: `${progress}%` }} />
            </div>
            <span>{progress}%</span>
          </div>
        ) : null}

        {error ? (
          <div className="inline-error">
            <Icon name="alert" size={15} /> {error}
            {duplicateId ? (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  onClose();
                  navigate(`/documents/${duplicateId}`);
                }}
              >
                查看已有文档
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
