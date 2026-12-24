import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  deleteSession,
  getSession,
  listSessions,
  renameSession,
  streamChat,
} from "../api/client";
import type {
  ChatMessage,
  ChatStreamEvent,
  Citation,
  QAPayload,
  RetrievalTrace,
  Session,
} from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icons";
import { MarkdownView } from "../components/MarkdownView";
import { Modal } from "../components/Modal";
import { RouteBadge } from "../components/Badge";
import { TagPill, TagSelector } from "../components/TagPill";
import {
  EmptyState,
  LoadingBlock,
  Spinner,
} from "../components/Ui";
import {
  formatDuration,
  formatRelative,
  truncate,
} from "../lib/format";
import { useApp } from "../state/AppContext";
import { useToast } from "../state/ToastContext";

interface LiveState {
  sessionId?: string;
  content: string;
  route?: string;
  confidence?: number;
  citations: Citation[];
  trace?: RetrievalTrace;
  qa?: QAPayload | null;
  stages: { stage: string; detail: string }[];
  error?: string;
}

const SUGGESTIONS = [
  {
    icon: "book" as const,
    title: "梳理知识脉络",
    prompt: "请概括这个知识库涵盖的核心主题，并列出主要章节。",
  },
  {
    icon: "search" as const,
    title: "定位具体条款",
    prompt: "文档中对关键流程有哪些明确要求？请引用原文说明。",
  },
  {
    icon: "sparkles" as const,
    title: "生成结构化摘要",
    prompt: "请用要点形式总结与这个主题最相关的内容，并标注出处。",
  },
  {
    icon: "qa" as const,
    title: "对比多个来源",
    prompt: "不同文档对这个问题的说法是否一致？存在哪些差异？",
  },
];

export function ChatPage() {
  const { selectedKb, selectedKbId, tags, loadingKbs, kbs, selectKb } = useApp();
  const { sessionId } = useParams<{ sessionId?: string }>();
  const navigate = useNavigate();
  const toast = useToast();

  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);
  const [input, setInput] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveState | null>(null);
  const [streamSessionId, setStreamSessionId] = useState<string | null>(null);
  const [sourceModal, setSourceModal] = useState<Citation | null>(null);
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const streamRef = useRef<LiveState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const autoScrollRef = useRef(true);
  const autoKbSwitchRef = useRef(false);

  const activeId = sessionId ?? streamSessionId;
  const activeTagObjects = useMemo(
    () => tags.filter((tag) => tagIds.includes(tag.id)),
    [tags, tagIds],
  );

  const refreshSessions = async (kbId = selectedKbId) => {
    if (!kbId) {
      setSessions([]);
      return;
    }
    setSessionsLoading(true);
    try {
      const data = await listSessions(kbId);
      setSessions(data);
    } catch {
      setSessions([]);
    } finally {
      setSessionsLoading(false);
    }
  };

  useEffect(() => {
    setTagIds([]);
    setTagPanelOpen(false);
    refreshSessions(selectedKbId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKbId]);

  useEffect(() => {
    if (!selectedKbId) {
      setMessages([]);
      setActiveSession(null);
      return;
    }
    if (!sessionId) {
      setMessages([]);
      setActiveSession(null);
      setLoadingSession(false);
      setStreamSessionId(null);
      return;
    }
    let cancelled = false;
    setLoadingSession(true);
    getSession(sessionId)
      .then((detail) => {
        if (cancelled) return;
        if (detail.session.kb_id !== selectedKbId) {
          autoKbSwitchRef.current = true;
          selectKb(detail.session.kb_id);
        }
        setActiveSession(detail.session);
        setMessages(detail.messages);
      })
      .catch((error: Error) => {
        if (cancelled) return;
        toast.error(error.message);
        navigate("/chat", { replace: true });
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, selectedKbId]);

  useEffect(() => {
    if (
      activeSession &&
      selectedKbId &&
      activeSession.kb_id !== selectedKbId &&
      !autoKbSwitchRef.current
    ) {
      abortRef.current?.abort();
      setBusy(false);
      setLive(null);
      setStreamSessionId(null);
      setActiveSession(null);
      setMessages([]);
      navigate("/chat", { replace: true });
    }
    autoKbSwitchRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKbId, activeSession?.id]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!autoScrollRef.current) return;
    const element = scrollRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, live?.content, live?.stages.length, loadingSession]);

  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 176)}px`;
  }, [input]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    autoScrollRef.current = distance < 120;
  };

  const updateLive = (patch: Partial<LiveState>) => {
    if (!streamRef.current) return;
    const next = { ...streamRef.current, ...patch };
    streamRef.current = next;
    setLive(next);
  };

  const handleEvent = (event: ChatStreamEvent) => {
    switch (event.type) {
      case "meta": {
        setStreamSessionId(event.session_id);
        setMessages((current) =>
          current.map((message) =>
            message.id.startsWith("local-user-")
              ? { ...message, id: event.user_message_id, session_id: event.session_id }
              : message,
          ),
        );
        setActiveSession((current) =>
          current ?? {
            id: event.session_id,
            kb_id: selectedKbId ?? "",
            title: event.title,
            message_count: 1,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            preview: null,
          },
        );
        refreshSessions();
        break;
      }
      case "status": {
        const stages = [
          ...(streamRef.current?.stages ?? []),
          { stage: event.stage, detail: event.detail },
        ].slice(-5);
        updateLive({ stages });
        break;
      }
      case "route":
        updateLive({
          route: event.route,
          confidence: event.confidence,
          qa: event.qa,
        });
        break;
      case "sources":
        updateLive({ citations: event.citations });
        break;
      case "trace":
        updateLive({ trace: event.trace });
        break;
      case "delta":
        updateLive({
          content: (streamRef.current?.content ?? "") + event.content,
        });
        break;
      case "error":
        updateLive({ error: event.message });
        toast.error(event.message);
        setBusy(false);
        break;
      case "done": {
        const current = streamRef.current;
        const citations = event.citations ?? current?.citations ?? [];
        const content =
          current?.content ||
          event.trace?.qa?.answer ||
          "（服务未返回文本内容）";
        const assistant: ChatMessage = {
          id: event.message_id ?? `local-assistant-${Date.now()}`,
          session_id: event.session_id,
          role: "assistant",
          content,
          meta: {
            route: event.route,
            confidence: current?.confidence ?? 0,
            qa: current?.qa ?? null,
            citations,
            trace: event.trace ?? null,
          },
          created_at: event.created_at || new Date().toISOString(),
        };
        setMessages((currentMessages) => [...currentMessages, assistant]);
        setLive(null);
        streamRef.current = null;
        setBusy(false);
        setStreamSessionId(event.session_id);
        refreshSessions();
        if (!sessionId) {
          navigate(`/chat/${event.session_id}`, { replace: true });
        }
        break;
      }
      default:
        break;
    }
  };

  const send = async () => {
    const query = input.trim();
    if (!selectedKb || !query || busy || loadingSession) return;
    autoScrollRef.current = true;
    const optimistic: ChatMessage = {
      id: `local-user-${Date.now()}`,
      session_id: sessionId ?? "",
      role: "user",
      content: query,
      meta: { tag_ids: tagIds, kb_id: selectedKb.id },
      created_at: new Date().toISOString(),
      pending: true,
    };
    setMessages((current) => [...current, optimistic]);
    setInput("");
    setLive({
      content: "",
      citations: [],
      stages: [{ stage: "准备检索", detail: "连接知识库…" }],
    });
    streamRef.current = {
      content: "",
      citations: [],
      stages: [{ stage: "准备检索", detail: "连接知识库…" }],
    };
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamChat(
        {
          kb_id: selectedKb.id,
          query,
          session_id: sessionId ?? streamSessionId,
          tag_ids: tagIds,
        },
        handleEvent,
        controller.signal,
      );
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        const current = streamRef.current;
        if (current?.content) {
          updateLive({ error: "已停止生成" });
        } else {
          setLive(null);
          setMessages((currentMessages) =>
            currentMessages.filter((message) => !message.id.startsWith("local-user-")),
          );
        }
        toast.info("已停止生成");
      } else {
        const message = (error as Error).message;
        if (streamRef.current) updateLive({ error: message });
        toast.error(message);
      }
      setBusy(false);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };

  const newChat = () => {
    abortRef.current?.abort();
    setBusy(false);
    setLive(null);
    streamRef.current = null;
    setStreamSessionId(null);
    setMessages([]);
    setActiveSession(null);
    setTagPanelOpen(false);
    if (sessionId) navigate("/chat");
  };

  const openRename = (session: Session) => {
    setRenameTarget(session);
    setRenameTitle(session.title);
  };

  const submitRename = async () => {
    if (!renameTarget || !renameTitle.trim()) return;
    setRenameBusy(true);
    try {
      const updated = await renameSession(renameTarget.id, renameTitle.trim());
      setSessions((current) =>
        current.map((item) => (item.id === updated.id ? { ...item, title: updated.title } : item)),
      );
      setActiveSession((current) =>
        current && current.id === updated.id ? { ...current, title: updated.title } : current,
      );
      setRenameTarget(null);
      toast.success("会话已重命名");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setRenameBusy(false);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteSession(deleteTarget.id);
      setSessions((current) => current.filter((item) => item.id !== deleteTarget.id));
      if (activeId === deleteTarget.id) {
        newChat();
      }
      setDeleteTarget(null);
      toast.success("会话已删除");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  if (loadingKbs) {
    return <LoadingBlock text="正在载入知识库…" />;
  }

  if (!kbs.length) {
    return (
      <div className="page">
        <EmptyState
          icon="knowledge"
          title="还没有可提问的知识库"
          description="先创建一个知识库，上传资料并打上标签，问答会优先命中高频问答，再进入混合检索。"
          action={
            <Link className="btn btn-primary" to="/knowledge-bases">
              <Icon name="plus" size={17} /> 新建知识库
            </Link>
          }
        />
      </div>
    );
  }

  const title = activeSession?.title ?? "新对话";

  return (
    <div className="chat-page">
      <aside className="session-panel">
        <div className="session-panel-head">
          <div>
            <p className="eyebrow">Conversations</p>
            <h2>会话</h2>
          </div>
          <button
            type="button"
            className="icon-button icon-button-bordered"
            onClick={newChat}
            aria-label="新建会话"
            title="新建会话"
          >
            <Icon name="plus" size={18} />
          </button>
        </div>
        <div className="session-list">
          {sessionsLoading && !sessions.length ? (
            <div className="session-loading">
              <Spinner size={16} /> 加载会话…
            </div>
          ) : null}
          {sessions.map((session) => (
            <div
              key={session.id}
              className={`session-row ${activeId === session.id ? "is-active" : ""}`}
            >
              <button
                type="button"
                className="session-main"
                onClick={() => navigate(`/chat/${session.id}`)}
                disabled={busy && activeId !== session.id}
              >
                <span className="session-title">{session.title}</span>
                <span className="session-preview">
                  {session.preview || "尚无消息"}
                </span>
                <span className="session-meta">
                  {formatRelative(session.updated_at)} · {session.message_count} 条
                </span>
              </button>
              <div className="session-actions">
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  onClick={() => openRename(session)}
                  aria-label="重命名会话"
                  title="重命名"
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  onClick={() => setDeleteTarget(session)}
                  aria-label="删除会话"
                  title="删除"
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
          ))}
          {!sessionsLoading && !sessions.length ? (
            <div className="session-empty">
              <Icon name="chat" size={22} />
              <p>还没有会话。提出第一个问题，系统会在这里保留上下文。</p>
            </div>
          ) : null}
        </div>
        <div className="session-panel-foot">
          <span className="mini-kb-dot" style={{ background: selectedKb?.color }} />
          {selectedKb?.name}
        </div>
      </aside>

      <section className="chat-panel">
        <header className="chat-header">
          <div className="chat-title-block">
            <h1>{title}</h1>
            <p>
              {selectedKb?.name}
              <span className="dot-separator">·</span>
              {activeTagObjects.length
                ? `限定标签：${activeTagObjects.map((tag) => tag.name).join("、")}`
                : "全库检索"}
            </p>
          </div>
          <div className="chat-header-actions">
            {busy ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => abortRef.current?.abort()}
              >
                <Icon name="stop" size={14} /> 停止
              </button>
            ) : null}
            <button type="button" className="btn btn-ghost btn-sm" onClick={newChat}>
              <Icon name="plus" size={15} /> 新对话
            </button>
          </div>
        </header>

        <div
          className="message-scroll"
          ref={scrollRef}
          onScroll={handleScroll}
        >
          {loadingSession ? (
            <LoadingBlock text="载入会话记录…" />
          ) : !messages.length && !live ? (
            <div className="chat-welcome">
              <div className="welcome-mark">
                <span>签</span>
              </div>
              <p className="eyebrow">Ask with evidence</p>
              <h2>向「{selectedKb?.name}」提问</h2>
              <p className="welcome-copy">
                答案优先来自高频问答缓存；未命中时会并发三路召回，经 RRF
                融合与精排后，仅把达到阈值的父块交给模型。每个结论都会留下可核查的出处。
              </p>
              <div className="suggestion-grid">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    type="button"
                    className="suggestion-card"
                    key={suggestion.title}
                    onClick={() => {
                      setInput(suggestion.prompt);
                      inputRef.current?.focus();
                    }}
                  >
                    <Icon name={suggestion.icon} size={19} />
                    <strong>{suggestion.title}</strong>
                    <span>{suggestion.prompt}</span>
                  </button>
                ))}
              </div>
              {!selectedKb?.ready_document_count && !selectedKb?.qa_count ? (
                <p className="welcome-hint">
                  当前知识库还没有已索引资料，
                  <Link to="/documents">先去上传文档</Link>，或添加几组高频问答。
                </p>
              ) : null}
            </div>
          ) : (
            <div className="message-list">
              {messages.map((message) => (
                <ChatMessageItem
                  key={message.id}
                  message={message}
                  onOpenCitation={setSourceModal}
                />
              ))}
              {live ? (
                <div className="message-row assistant">
                  <div className="assistant-avatar">签</div>
                  <div className="message-content">
                    <div className="message-meta-row">
                      <span className="message-author">雨涛助手</span>
                      {live.route ? <RouteBadge route={live.route} /> : null}
                      {live.route === "exact" || live.route === "fuzzy_bm25" ? (
                        <span className="confidence-chip">
                          置信度 {(live.confidence ?? 0).toFixed(3)}
                        </span>
                      ) : null}
                      {busy ? <span className="streaming-pill"><Spinner size={11} /> 生成中</span> : null}
                    </div>
                    {live.stages.length && !live.content ? (
                      <div className="stream-stages">
                        {live.stages.slice(-2).map((stage, index) => (
                          <div className="stream-stage" key={`${stage.stage}-${index}`}>
                            <span className={index === live.stages.slice(-2).length - 1 ? "is-current" : ""} />
                            <strong>{stage.stage}</strong>
                            <small>{stage.detail}</small>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {live.content ? (
                      <div className="assistant-bubble">
                        <MarkdownView content={live.content} />
                        {busy ? <span className="typing-cursor" /> : null}
                      </div>
                    ) : !live.error ? (
                      <div className="assistant-bubble placeholder-bubble">
                        <span className="thinking-line" />
                        <span className="thinking-line short" />
                      </div>
                    ) : null}
                    {live.qa?.matched_question ? (
                      <div className="qa-hit-note">
                        <Icon name="zap" size={15} />
                        命中问答：{live.qa.matched_question}
                      </div>
                    ) : null}
                    {live.citations.length ? (
                      <CitationGrid citations={live.citations} onOpen={setSourceModal} />
                    ) : null}
                    {live.trace ? <TraceDetails trace={live.trace} qa={live.qa} /> : null}
                    {live.error ? (
                      <div className="inline-error">
                        <Icon name="alert" size={15} /> {live.error}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        <footer className="composer-wrap">
          <div className="composer-toolbar">
            <div className="composer-tools-left">
              <button
                type="button"
                className={`tag-filter-trigger ${tagIds.length ? "is-active" : ""}`}
                onClick={() => setTagPanelOpen((open) => !open)}
                disabled={busy}
              >
                <Icon name="tags" size={15} />
                {tagIds.length ? `${tagIds.length} 个标签` : "全库标签"}
                <Icon name="chevron-down" size={13} />
              </button>
              {activeTagObjects.map((tag) => (
                <TagPill
                  key={tag.id}
                  tag={tag}
                  small
                  onRemove={() => setTagIds((current) => current.filter((id) => id !== tag.id))}
                />
              ))}
              {!tags.length ? (
                <Link className="text-button text-button-muted" to="/tags">
                  创建标签以限定范围
                </Link>
              ) : null}
            </div>
            <span className="composer-model">
              <Icon name="database" size={13} />
              {selectedKb?.ready_document_count ?? 0} 篇已索引
            </span>
          </div>

          {tagPanelOpen ? (
            <div className="tag-filter-panel">
              <div className="tag-filter-panel-head">
                <strong>限定检索标签</strong>
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  onClick={() => setTagPanelOpen(false)}
                  aria-label="关闭标签筛选"
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <TagSelector
                tags={tags}
                selected={tagIds}
                onChange={setTagIds}
                emptyHint="还没有标签。标签体系可从文档与 QA 两侧共同建立。"
              />
            </div>
          ) : null}

          <div className="composer">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={
                selectedKb
                  ? `向「${selectedKb.name}」提问，可指定标签缩小范围…`
                  : "请选择知识库"
              }
              rows={1}
              disabled={!selectedKb || loadingSession}
              aria-label="输入问题"
            />
            <button
              type="button"
              className="send-button"
              onClick={send}
              disabled={!selectedKb || !input.trim() || busy || loadingSession}
              aria-label="发送问题"
            >
              {busy ? <Icon name="stop" size={18} /> : <Icon name="send" size={18} />}
            </button>
          </div>
          <div className="composer-hint">
            <span>
              <kbd className="kbd">Enter</kbd> 发送 · <kbd className="kbd">Shift</kbd>+
              <kbd className="kbd">Enter</kbd> 换行
            </span>
            <span>仅使用达到 rerank 阈值的内容作答</span>
          </div>
        </footer>
      </section>

      <Modal
        open={Boolean(sourceModal)}
        title="引用原文"
        subtitle={
          sourceModal
            ? `${sourceModal.document_title} · 精排得分 ${sourceModal.score.toFixed(3)}`
            : undefined
        }
        onClose={() => setSourceModal(null)}
        size="lg"
      >
        {sourceModal ? (
          <div className="source-modal">
            <div className="source-meta">
              <span className="source-index">[{sourceModal.index}]</span>
              <span>{sourceModal.heading_path || "正文"}</span>
              <span className="dot-separator">·</span>
              <span>召回变体：{sourceModal.query_variant || "原始问题"}</span>
              {sourceModal.rrf_score ? (
                <>
                  <span className="dot-separator">·</span>
                  <span className="mono">RRF {sourceModal.rrf_score.toFixed(5)}</span>
                </>
              ) : null}
            </div>
            <div className="source-content">{sourceModal.content}</div>
            <div className="modal-inline-actions">
              <Link
                className="btn btn-ghost btn-sm"
                to={`/documents/${sourceModal.document_id}`}
                onClick={() => setSourceModal(null)}
              >
                <Icon name="documents" size={15} /> 查看文档
              </Link>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(renameTarget)}
        title="重命名会话"
        onClose={() => setRenameTarget(null)}
        size="sm"
        closeOnBackdrop={!renameBusy}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRenameTarget(null)}
              disabled={renameBusy}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={submitRename}
              disabled={renameBusy || !renameTitle.trim()}
            >
              {renameBusy ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <label className="field">
          <span>会话标题</span>
          <input
            value={renameTitle}
            onChange={(event) => setRenameTitle(event.target.value)}
            maxLength={180}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === "Enter") submitRename();
            }}
          />
        </label>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除这个会话？"
        description={
          <>
            会话「{deleteTarget?.title}」及其消息记录会一并删除，此操作不可撤销。
          </>
        }
        confirmLabel="删除会话"
        danger
        busy={deleteBusy}
        onConfirm={submitDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function ChatMessageItem({
  message,
  onOpenCitation,
}: {
  message: ChatMessage;
  onOpenCitation: (citation: Citation) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="message-row user">
        <div className="user-bubble">{message.content}</div>
        <div className="user-avatar">你</div>
      </div>
    );
  }
  const meta = message.meta;
  const citations = meta?.citations ?? [];
  return (
    <div className="message-row assistant">
      <div className="assistant-avatar">签</div>
      <div className="message-content">
        <div className="message-meta-row">
          <span className="message-author">雨涛助手</span>
          {meta?.route ? <RouteBadge route={meta.route} /> : null}
          {meta?.route === "exact" || meta?.route === "fuzzy_bm25" ? (
            <span className="confidence-chip">
              置信度 {(meta.confidence ?? 0).toFixed(3)}
            </span>
          ) : null}
          {meta?.route === "rag" && citations.length ? (
            <span className="confidence-chip">{citations.length} 个引用父块</span>
          ) : null}
        </div>
        <div className="assistant-bubble">
          <MarkdownView content={message.content} />
        </div>
        {meta?.qa?.matched_question ? (
          <div className="qa-hit-note">
            <Icon name="zap" size={15} />
            命中问答：{meta.qa.matched_question}
          </div>
        ) : null}
        {citations.length ? (
          <CitationGrid citations={citations} onOpen={onOpenCitation} />
        ) : null}
        {meta?.trace ? <TraceDetails trace={meta.trace} qa={meta.qa} /> : null}
      </div>
    </div>
  );
}

function CitationGrid({
  citations,
  onOpen,
}: {
  citations: Citation[];
  onOpen: (citation: Citation) => void;
}) {
  return (
    <div className="citation-block">
      <p className="citation-title">
        <Icon name="book" size={14} /> 引用来源
      </p>
      <div className="citation-grid">
        {citations.map((citation) => (
          <button
            type="button"
            className="citation-card"
            key={`${citation.index}-${citation.parent_id}`}
            onClick={() => onOpen(citation)}
          >
            <span className="citation-index">[{citation.index}]</span>
            <span className="citation-main">
              <strong>{citation.document_title}</strong>
              <small>{truncate(citation.heading_path, 48) || "正文"}</small>
            </span>
            <span className="citation-score">{citation.score.toFixed(2)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function TraceDetails({ trace, qa }: { trace: RetrievalTrace; qa?: QAPayload | null }) {
  const candidates = trace.candidates ?? [];
  const timings = trace.timings ?? {};
  const totalMs =
    timings.total_ms ?? timings.pipeline_total_ms ?? timings.qa_ms ?? null;
  return (
    <details className="trace-box">
      <summary>
        <span className="trace-summary-title">
          <Icon name="lab" size={14} /> 检索路径
        </span>
        <span className="trace-summary-meta">
          {totalMs !== null ? formatDuration(Number(totalMs)) : "查看细节"}
        </span>
        <Icon name="chevron-down" size={14} className="trace-chevron" />
      </summary>
      <div className="trace-content">
        {qa?.candidates?.length ? (
          <div className="trace-section">
            <h4>BM25 候选</h4>
            <div className="trace-table">
              {qa.candidates.map((candidate) => (
                <div className="trace-table-row" key={candidate.id}>
                  <span>{truncate(candidate.question, 44)}</span>
                  <span>BM25 {candidate.score.toFixed(3)}</span>
                  <span>P {candidate.softmax.toFixed(3)}</span>
                  <span>重叠 {candidate.token_overlap.toFixed(2)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {trace.queries?.length ? (
          <div className="trace-section">
            <h4>查询变体</h4>
            <div className="variant-chips">
              {trace.queries.map((variant, index) => (
                <span className={`variant-chip variant-${variant.kind}`} key={`${variant.kind}-${index}`}>
                  <strong>{variant.label}</strong>
                  <span>{variant.text}</span>
                  <em>×{variant.weight}</em>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <div className="trace-facts">
          {trace.vector_hits !== undefined ? (
            <span>向量命中 {trace.vector_hits}</span>
          ) : null}
          {trace.fused_parent_count !== undefined ? (
            <span>融合父块 {trace.fused_parent_count}</span>
          ) : null}
          {trace.accepted !== undefined ? <span>最终入选 {trace.accepted}</span> : null}
          {trace.rerank_applied !== undefined ? (
            <span>{trace.rerank_applied ? "精排已生效" : "精排未生效"}</span>
          ) : null}
          {trace.fallback_reason ? <span>降级原因：{trace.fallback_reason}</span> : null}
        </div>

        {candidates.length ? (
          <div className="trace-section">
            <h4>父块候选（Top {Math.min(candidates.length, 10)}）</h4>
            <div className="trace-table candidate-table">
              <div className="trace-table-head">
                <span>#</span>
                <span>父块</span>
                <span>RRF</span>
                <span>精排</span>
              </div>
              {candidates.slice(0, 10).map((candidate) => (
                <div
                  className={`trace-table-row ${candidate.accepted ? "is-accepted" : ""}`}
                  key={candidate.parent_id}
                >
                  <span>{candidate.rank}</span>
                  <span title={candidate.heading_path}>{truncate(candidate.heading_path || candidate.document_title, 58)}</span>
                  <span className="mono">{candidate.rrf_score.toFixed(5)}</span>
                  <span className="mono">
                    {candidate.rerank_score === null ? "—" : candidate.rerank_score.toFixed(3)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}
