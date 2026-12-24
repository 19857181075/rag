import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  deleteDocument,
  documentDownloadUrl,
  getDocument,
  listChunks,
  reprocessDocument,
  updateDocument,
} from "../api/client";
import type { DocumentDetail, ParentChunk } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { StatusBadge } from "../components/Badge";
import { Icon } from "../components/Icons";
import { MarkdownView } from "../components/MarkdownView";
import { Modal } from "../components/Modal";
import { TagPill, TagSelector } from "../components/TagPill";
import {
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  Spinner,
} from "../components/Ui";
import {
  formatBytes,
  formatDate,
  formatNumber,
  PARSER_LABELS,
  truncate,
} from "../lib/format";
import { useApp } from "../state/AppContext";
import { useToast } from "../state/ToastContext";

type Tab = "preview" | "markdown" | "chunks";

export function DocumentDetailPage() {
  const { documentId } = useParams<{ documentId: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { tags, refreshKBs, refreshTags } = useApp();
  const [document, setDocument] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("preview");
  const [chunks, setChunks] = useState<ParentChunk[] | null>(null);
  const [chunksLoading, setChunksLoading] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);

  const load = (showLoading = false) => {
    if (!documentId) return;
    if (showLoading) setLoading(true);
    getDocument(documentId)
      .then((data) => {
        setDocument(data);
        setError(null);
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setDocument(null);
    setChunks(null);
    setTab("preview");
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  useEffect(() => {
    if (!document || !["queued", "processing"].includes(document.status)) return;
    const timer = window.setInterval(() => load(false), 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document?.status, documentId]);

  useEffect(() => {
    if (tab !== "chunks" || !documentId || chunks) return;
    if (!document || document.status !== "ready") return;
    setChunksLoading(true);
    listChunks(documentId)
      .then(setChunks)
      .catch((reason: Error) => toast.error(reason.message))
      .finally(() => setChunksLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, documentId, document?.status, chunks]);

  if (loading && !document) {
    return (
      <div className="page">
        <LoadingBlock text="正在读取文档…" />
      </div>
    );
  }

  if (error || !document) {
    return (
      <div className="page">
        <ErrorBlock message={error ?? "文档不存在"} onRetry={() => load(true)} />
        <Link to="/documents" className="text-link back-link">
          <Icon name="arrow-left" size={15} /> 返回文档库
        </Link>
      </div>
    );
  }

  const openEdit = () => {
    setEditTitle(document.title);
    setEditTags(document.tags.map((tag) => tag.id));
    setEditOpen(true);
  };

  const saveEdit = async () => {
    if (!editTitle.trim()) return;
    setEditBusy(true);
    try {
      const updated = await updateDocument(document.id, {
        title: editTitle.trim(),
        tag_ids: editTags,
      });
      setDocument((current) =>
        current
          ? {
              ...current,
              ...updated,
              markdown_text: current.markdown_text,
              markdown_available: current.markdown_available,
              raw_available: current.raw_available,
              sha256: current.sha256,
            }
          : current,
      );
      setEditOpen(false);
      toast.success("文档信息已更新");
      refreshTags().catch(() => undefined);
      refreshKBs().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  const reprocess = async () => {
    setReprocessing(true);
    try {
      await reprocessDocument(document.id);
      toast.success("已重新加入解析队列");
      setChunks(null);
      load(false);
      refreshKBs().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setReprocessing(false);
    }
  };

  const submitDelete = async () => {
    setDeleteBusy(true);
    try {
      await deleteDocument(document.id);
      toast.success("文档已删除");
      refreshKBs().catch(() => undefined);
      refreshTags().catch(() => undefined);
      navigate("/documents");
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const isWorking = document.status === "queued" || document.status === "processing";

  return (
    <div className="page">
      <Link to="/documents" className="text-link back-link">
        <Icon name="arrow-left" size={15} /> 返回文档库
      </Link>

      <PageHeader
        eyebrow="文档详情"
        title={document.title}
        description={
          <span className="doc-subtitle">
            <span>{document.filename}</span>
            <span className="dot-separator">·</span>
            <span>{formatBytes(document.size_bytes)}</span>
            <span className="dot-separator">·</span>
            <StatusBadge status={document.status} />
            {document.parser ? (
              <>
                <span className="dot-separator">·</span>
                <span>{PARSER_LABELS[document.parser] ?? document.parser}</span>
              </>
            ) : null}
          </span>
        }
        actions={
          <>
            {document.raw_available ? (
              <a
                className="btn btn-ghost"
                href={documentDownloadUrl(document.id)}
                download
              >
                <Icon name="download" size={16} /> 下载原文
              </a>
            ) : null}
            <button type="button" className="btn btn-ghost" onClick={openEdit}>
              <Icon name="edit" size={16} /> 编辑信息
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={reprocess}
              disabled={isWorking || reprocessing}
            >
              {reprocessing ? <Spinner size={15} /> : <Icon name="refresh" size={16} />}
              重新解析
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-danger-text"
              onClick={() => setDeleteOpen(true)}
            >
              <Icon name="trash" size={16} /> 删除
            </button>
          </>
        }
      />

      <div className="doc-meta-grid">
        <div className="meta-card">
          <span>标签</span>
          <div className="table-tags">
            {document.tags.length ? (
              document.tags.map((tag) => <TagPill key={tag.id} tag={tag} small />)
            ) : (
              <span className="muted">未标注</span>
            )}
          </div>
        </div>
        <div className="meta-card">
          <span>页面 / 字符</span>
          <strong>
            {document.page_count || "—"} 页 · {document.char_count.toLocaleString()} 字
          </strong>
        </div>
        <div className="meta-card">
          <span>父块 / 子块</span>
          <strong>
            {document.parent_count} / {document.chunk_count}
          </strong>
        </div>
        <div className="meta-card">
          <span>完成时间</span>
          <strong>{formatDate(document.indexed_at)}</strong>
        </div>
        <div className="meta-card meta-card-wide">
          <span>SHA-256</span>
          <code>{document.sha256}</code>
        </div>
      </div>

      {isWorking ? (
        <div className="panel processing-banner">
          <div className="processing-copy">
            <Spinner size={22} />
            <div>
              <strong>{document.stage || "正在处理"}</strong>
              <p>解析、切片与向量写入在后台 worker 中执行，状态会自动刷新。</p>
            </div>
          </div>
          <div className="processing-progress">
            <div className="progress-track">
              <span style={{ width: `${document.progress}%` }} />
            </div>
            <strong>{document.progress}%</strong>
          </div>
        </div>
      ) : null}

      {document.status === "failed" ? (
        <div className="panel failed-banner">
          <Icon name="alert" size={20} />
          <div>
            <strong>解析失败</strong>
            <p>{document.error_message || "未知错误，请检查解析服务后重试。"}</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={reprocess}>
            重试
          </button>
        </div>
      ) : null}

      <div className="tabs">
        <button
          type="button"
          className={tab === "preview" ? "is-active" : ""}
          onClick={() => setTab("preview")}
        >
          <Icon name="eye" size={15} /> Markdown 预览
        </button>
        <button
          type="button"
          className={tab === "markdown" ? "is-active" : ""}
          onClick={() => setTab("markdown")}
          disabled={!document.markdown_available}
        >
          <Icon name="file" size={15} /> 源文本
        </button>
        <button
          type="button"
          className={tab === "chunks" ? "is-active" : ""}
          onClick={() => setTab("chunks")}
          disabled={document.status !== "ready"}
        >
          <Icon name="layers" size={15} /> 切片结构
        </button>
      </div>

      {tab === "preview" ? (
        <div className="panel markdown-panel">
          {document.markdown_text ? (
            <MarkdownView content={document.markdown_text} />
          ) : (
            <div className="mini-empty">
              <Icon name="file" size={26} />
              <p>
                {isWorking
                  ? "解析完成后会在这里显示 Markdown 预览。"
                  : "没有可用的 Markdown 内容。"}
              </p>
            </div>
          )}
        </div>
      ) : null}

      {tab === "markdown" ? (
        <div className="panel">
          <pre className="markdown-source">{document.markdown_text || ""}</pre>
        </div>
      ) : null}

      {tab === "chunks" ? (
        <div className="chunk-list">
          {chunksLoading ? <LoadingBlock text="正在读取切片结构…" /> : null}
          {chunks?.map((parent) => (
            <details className="parent-card" key={parent.id} open>
              <summary>
                <span className="parent-index">{String(parent.section_index + 1).padStart(2, "0")}</span>
                <span className="parent-title">
                  <strong>{parent.heading || "未命名章节"}</strong>
                  <small>{parent.heading_path || "根章节"}</small>
                </span>
                <span className="parent-meta">
                  {parent.char_count.toLocaleString()} 字 · {parent.children.length} 子块
                </span>
                <Icon name="chevron-down" size={15} className="parent-chevron" />
              </summary>
              <div className="parent-body">
                <div className="parent-content">{parent.content}</div>
                <div className="children-list">
                  {parent.children.map((child) => (
                    <div className="child-card" key={child.id}>
                      <div className="child-head">
                        <span>子块 {child.chunk_index + 1}</span>
                        <span>{child.char_count} 字</span>
                      </div>
                      <p>{child.content}</p>
                    </div>
                  ))}
                </div>
              </div>
            </details>
          ))}
          {!chunks?.length && !chunksLoading && document.status === "ready" ? (
            <div className="mini-empty">
              <Icon name="layers" size={26} />
              <p>这份文档尚未生成切片，可尝试重新解析。</p>
            </div>
          ) : null}
        </div>
      ) : null}

      <Modal
        open={editOpen}
        title="编辑文档信息"
        subtitle="修改标签不会触发向量重建，检索时会即时生效"
        onClose={() => setEditOpen(false)}
        size="lg"
        closeOnBackdrop={!editBusy}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setEditOpen(false)}
              disabled={editBusy}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={saveEdit}
              disabled={editBusy || !editTitle.trim()}
            >
              {editBusy ? "保存中…" : "保存修改"}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="doc-title">文档标题</label>
          <input
            id="doc-title"
            value={editTitle}
            onChange={(event) => setEditTitle(event.target.value)}
            maxLength={255}
          />
        </div>
        <div className="field">
          <span>标签</span>
          <TagSelector tags={tags} selected={editTags} onChange={setEditTags} />
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title="删除这份文档？"
        description={
          <>
            原文、Markdown、图片、{formatNumber(document.chunk_count)} 个子块及其向量都将被清理。
          </>
        }
        confirmLabel="删除文档"
        danger
        busy={deleteBusy}
        onConfirm={submitDelete}
        onClose={() => setDeleteOpen(false)}
      />
    </div>
  );
}
