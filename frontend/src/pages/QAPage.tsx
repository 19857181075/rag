import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  createQA,
  deleteQA,
  exportQA,
  importQA,
  listQA,
  testQA,
  updateQA,
} from "../api/client";
import type {
  ImportResult,
  Page,
  QAPair,
  QATestResult,
} from "../api/types";
import { RouteBadge } from "../components/Badge";
import { ConfirmDialog } from "../components/ConfirmDialog";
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
  formatDuration,
  formatNumber,
  formatRelative,
  SOURCE_LABELS,
  truncate,
} from "../lib/format";
import { useApp } from "../state/AppContext";
import { useToast } from "../state/ToastContext";

type EnabledFilter = "all" | "enabled" | "disabled";

const ENABLED_TABS: { value: EnabledFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "enabled", label: "已启用" },
  { value: "disabled", label: "已停用" },
];

interface QAForm {
  question: string;
  answer: string;
  tagIds: string[];
  enabled: boolean;
}

const EMPTY_FORM: QAForm = {
  question: "",
  answer: "",
  tagIds: [],
  enabled: true,
};

export function QAPage() {
  const { selectedKb, selectedKbId, tags, refreshTags, refreshKBs } = useApp();
  const toast = useToast();
  const [data, setData] = useState<Page<QAPair> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilter>("all");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<QAPair | null>(null);
  const [form, setForm] = useState<QAForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<QAPair | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [toggleBusy, setToggleBusy] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [testQuery, setTestQuery] = useState("");
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const pageSize = 20;

  const openTest = (query = "") => {
    setTestQuery(query);
    setTestOpen(true);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
    setTagIds([]);
  }, [selectedKbId]);

  const load = (showLoading = false) => {
    if (!selectedKbId) {
      setLoading(false);
      return;
    }
    if (showLoading) setLoading(true);
    listQA({
      kb_id: selectedKbId,
      q: debouncedSearch || undefined,
      tag_ids: tagIds,
      enabled:
        enabledFilter === "all" ? undefined : enabledFilter === "enabled",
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
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKbId, debouncedSearch, enabledFilter, tagIds, page]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setEditorOpen(true);
  };

  const openEdit = (pair: QAPair) => {
    setEditing(pair);
    setForm({
      question: pair.question,
      answer: pair.answer,
      tagIds: pair.tags.map((tag) => tag.id),
      enabled: pair.enabled,
    });
    setEditorOpen(true);
  };

  const submitEditor = async () => {
    if (!selectedKbId || !form.question.trim() || !form.answer.trim()) return;
    setSaving(true);
    try {
      if (editing) {
        await updateQA(editing.id, {
          question: form.question.trim(),
          answer: form.answer.trim(),
          tag_ids: form.tagIds,
          enabled: form.enabled,
        });
        toast.success("问答对已更新，QA 缓存已刷新");
      } else {
        await createQA({
          kb_id: selectedKbId,
          question: form.question.trim(),
          answer: form.answer.trim(),
          tag_ids: form.tagIds,
          enabled: form.enabled,
        });
        toast.success("问答对已创建，可被 Redis / BM25 层优先命中");
        setPage(1);
      }
      setEditorOpen(false);
      load(false);
      refreshTags().catch(() => undefined);
      refreshKBs().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (pair: QAPair) => {
    setToggleBusy(pair.id);
    try {
      await updateQA(pair.id, { enabled: !pair.enabled });
      toast.success(pair.enabled ? "已停用该问答对" : "已启用该问答对");
      load(false);
      refreshKBs().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setToggleBusy(null);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteQA(deleteTarget.id);
      toast.success("问答对已删除");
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

  const handleImport = async (file: File) => {
    if (!selectedKbId) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error("CSV 文件不能超过 5MB");
      return;
    }
    setImporting(true);
    try {
      const result = await importQA(selectedKbId, file);
      setImportResult(result);
      load(false);
      refreshTags().catch(() => undefined);
      refreshKBs().catch(() => undefined);
      if (result.imported) {
        toast.success(`成功导入 ${result.imported} 组问答`);
      } else {
        toast.info("没有导入新的问答对");
      }
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const handleExport = async () => {
    if (!selectedKbId) return;
    setExporting(true);
    try {
      await exportQA(selectedKbId);
      toast.success("CSV 已导出");
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const toggleTag = (tagId: string) => {
    setPage(1);
    setTagIds((current) =>
      current.includes(tagId)
        ? current.filter((id) => id !== tagId)
        : [...current, tagId],
    );
  };

  if (!selectedKb) {
    return (
      <div className="page">
        <PageHeader
          eyebrow="知识资产 · QA"
          title="高频问答"
          description="问答对是检索链路的第一层：精确命中或高置信 BM25 命中可以直接返回，无需进入 RAG。"
        />
        <EmptyState
          icon="knowledge"
          title="请选择或创建知识库"
          description="问答对按知识库隔离，并与文档共享标签体系。"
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
        eyebrow="知识资产 · QA"
        title="高频问答"
        description={`「${selectedKb.name}」的问答对会同步进 Redis 并参与 BM25 置信判定。命中阈值之上的问题不进入 RAG，直接返回标准答案。`}
        actions={
          <>
            <input
              ref={importRef}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) handleImport(file);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => importRef.current?.click()}
              disabled={importing}
            >
              {importing ? <Spinner size={15} /> : <Icon name="upload" size={16} />}
              导入 CSV
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleExport}
              disabled={exporting || !data?.total}
            >
              {exporting ? <Spinner size={15} /> : <Icon name="download" size={16} />}
              导出
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => openTest()}
            >
              <Icon name="zap" size={16} /> 命中测试
            </button>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Icon name="plus" size={17} /> 新建问答
            </button>
          </>
        }
      />

      <div className="qa-layer-strip">
        <div className="qa-layer-step">
          <span>01</span>
          <div>
            <strong>Redis 精确查找</strong>
            <small>标准化问题完全一致即返回</small>
          </div>
        </div>
        <Icon name="arrow-right" size={15} className="qa-layer-arrow" />
        <div className="qa-layer-step">
          <span>02</span>
          <div>
            <strong>jieba + BM25</strong>
            <small>与全库问题比对，softmax 归一化</small>
          </div>
        </div>
        <Icon name="arrow-right" size={15} className="qa-layer-arrow" />
        <div className="qa-layer-step">
          <span>03</span>
          <div>
            <strong>高置信闸门</strong>
            <small>达标直出答案，否则进入 RAG</small>
          </div>
        </div>
        <span className="qa-layer-count">
          {formatNumber(data?.total ?? selectedKb.qa_count)} 组问答
        </span>
      </div>

      <div className="filter-bar">
        <div className="search-box">
          <Icon name="search" size={16} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索问题…"
            aria-label="搜索问答"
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
          {ENABLED_TABS.map((tab) => (
            <button
              type="button"
              key={tab.value}
              className={enabledFilter === tab.value ? "is-active" : ""}
              onClick={() => {
                setEnabledFilter(tab.value);
                setPage(1);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`filter-toggle ${
            tagFilterOpen || tagIds.length ? "is-active" : ""
          }`}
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

      {tagIds.length ? (
        <div className="active-filter-chips">
          <span>当前筛选：</span>
          {tags
            .filter((tag) => tagIds.includes(tag.id))
            .map((tag) => (
              <TagPill
                key={tag.id}
                tag={tag}
                small
                onRemove={() => toggleTag(tag.id)}
              />
            ))}
        </div>
      ) : null}

      {error ? <ErrorBlock message={error} onRetry={() => load(true)} /> : null}
      {loading && !data ? <LoadingBlock text="正在读取问答对…" /> : null}

      {data ? (
        <div className="panel table-panel">
          <div className="table-scroll">
            <table className="data-table qa-table">
              <thead>
                <tr>
                  <th>问题 / 标准答案</th>
                  <th>标签</th>
                  <th>状态</th>
                  <th>来源</th>
                  <th>命中</th>
                  <th>更新时间</th>
                  <th className="align-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((pair) => (
                  <tr key={pair.id} className={!pair.enabled ? "row-muted" : ""}>
                    <td>
                      <div className="qa-question">{pair.question}</div>
                      <div className="qa-answer-preview">{truncate(pair.answer, 110)}</div>
                    </td>
                    <td>
                      <div className="table-tags">
                        {pair.tags.slice(0, 3).map((tag) => (
                          <TagPill tag={tag} key={tag.id} small />
                        ))}
                        {pair.tags.length > 3 ? (
                          <span className="more-tags">+{pair.tags.length - 3}</span>
                        ) : null}
                        {!pair.tags.length ? <span className="muted">未标注</span> : null}
                      </div>
                    </td>
                    <td>
                      <div className="switch-cell">
                        <button
                          type="button"
                          className={`switch ${pair.enabled ? "is-on" : ""}`}
                          role="switch"
                          aria-checked={pair.enabled}
                          aria-label={pair.enabled ? "停用问答" : "启用问答"}
                          disabled={toggleBusy === pair.id}
                          onClick={() => toggleEnabled(pair)}
                        >
                          <span />
                        </button>
                        <small>{pair.enabled ? "启用" : "停用"}</small>
                      </div>
                    </td>
                    <td>
                      <span className="source-chip">
                        {SOURCE_LABELS[pair.source] ?? pair.source}
                      </span>
                    </td>
                    <td>
                      <span className="hit-count">{pair.hit_count}</span>
                      {pair.last_hit_at ? (
                        <small className="table-metric-sub">
                          {formatRelative(pair.last_hit_at)}
                        </small>
                      ) : (
                        <small className="table-metric-sub">尚未命中</small>
                      )}
                    </td>
                    <td>
                      <span className="table-time">{formatRelative(pair.updated_at)}</span>
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="icon-button icon-button-sm"
                          title="命中测试"
                          aria-label="命中测试"
                          onClick={() => openTest(pair.question)}
                        >
                          <Icon name="zap" size={15} />
                        </button>
                        <button
                          type="button"
                          className="icon-button icon-button-sm"
                          title="编辑"
                          aria-label="编辑"
                          onClick={() => openEdit(pair)}
                        >
                          <Icon name="edit" size={16} />
                        </button>
                        <button
                          type="button"
                          className="icon-button icon-button-sm is-danger"
                          title="删除"
                          aria-label="删除"
                          onClick={() => setDeleteTarget(pair)}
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
              icon="qa"
              title={
                debouncedSearch || enabledFilter !== "all" || tagIds.length
                  ? "没有匹配的问答对"
                  : "还没有问答对"
              }
              description={
                debouncedSearch || enabledFilter !== "all" || tagIds.length
                  ? "调整搜索、状态或标签筛选后再试。"
                  : "录入高频问题的标准答案，或从 CSV 批量导入。命中后可直接跳过 RAG。"
              }
              compact
              action={
                !debouncedSearch && enabledFilter === "all" && !tagIds.length ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={openCreate}
                  >
                    <Icon name="plus" size={15} /> 新建问答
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

      <div className="qa-footnote">
        <Icon name="info" size={16} />
        <div>
          <strong>CSV 格式</strong>
          <p>
            表头至少包含 <code>question</code>（或“问题”）与 <code>answer</code>
            （或“答案”），可选 <code>tags</code>（分号分隔）与 <code>enabled</code>。
            单次最多 2000 行，重复问题会自动跳过。
          </p>
        </div>
      </div>

      <Modal
        open={editorOpen}
        title={editing ? "编辑问答对" : "新建问答对"}
        subtitle="问题与答案会参与精确查找和 BM25 置信判定"
        onClose={() => setEditorOpen(false)}
        size="lg"
        closeOnBackdrop={!saving}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setEditorOpen(false)}
              disabled={saving}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={submitEditor}
              disabled={saving || !form.question.trim() || !form.answer.trim()}
            >
              {saving ? <Spinner size={15} /> : null}
              {saving ? "保存中…" : editing ? "保存修改" : "创建问答"}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="qa-question">
            问题 <span className="required-mark">*</span>
          </label>
          <textarea
            id="qa-question"
            rows={2}
            value={form.question}
            onChange={(event) => setForm({ ...form, question: event.target.value })}
            placeholder="用户会怎么问？建议使用完整、自然的中文问句"
            maxLength={2000}
            autoFocus
          />
          <span className="field-hint">
            标准化后（去空白、标点、转小写）在知识库内必须唯一。
          </span>
        </div>
        <div className="field">
          <label htmlFor="qa-answer">
            标准答案 <span className="required-mark">*</span>
          </label>
          <textarea
            id="qa-answer"
            rows={7}
            value={form.answer}
            onChange={(event) => setForm({ ...form, answer: event.target.value })}
            placeholder="写下可以直接返回给用户的答案，尽量完整、可独立阅读。"
            maxLength={20000}
          />
        </div>
        <div className="field">
          <span>标签</span>
          <TagSelector tags={tags} selected={form.tagIds} onChange={(ids) => setForm({ ...form, tagIds: ids })} />
          <span className="field-hint">
            标签决定这条问答参与哪些标签下的查询，留空表示不限制。
          </span>
        </div>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
          />
          <span>
            <strong>启用该问答</strong>
            <small>停用后不参与 Redis 同步和 BM25 匹配，历史命中记录保留。</small>
          </span>
        </label>
      </Modal>

      <QATestModal
        open={testOpen}
        kbId={selectedKbId}
        tags={tags}
        initialQuery={testQuery}
        onClose={() => setTestOpen(false)}
      />

      <Modal
        open={Boolean(importResult)}
        title="CSV 导入结果"
        onClose={() => setImportResult(null)}
        size="md"
        footer={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setImportResult(null)}
          >
            知道了
          </button>
        }
      >
        {importResult ? (
          <div className="import-result">
            <div className="import-stats">
              <div>
                <strong>{importResult.imported}</strong>
                <span>成功导入</span>
              </div>
              <div>
                <strong>{importResult.skipped}</strong>
                <span>跳过</span>
              </div>
              <div>
                <strong>{importResult.created_tags}</strong>
                <span>新建标签</span>
              </div>
            </div>
            {importResult.errors.length ? (
              <div className="import-errors">
                <strong>部分行未导入</strong>
                <ul>
                  {importResult.errors.map((message, index) => (
                    <li key={`${message}-${index}`}>{message}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="field-hint">所有有效行均已导入。</p>
            )}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除这组问答对？"
        description={
          <>
            问题「{truncate(deleteTarget?.question ?? "", 60)}」及其答案会被永久删除，
            并立即刷新该知识库的 QA 缓存。
          </>
        }
        confirmLabel="删除问答"
        danger
        busy={deleteBusy}
        onConfirm={submitDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function QATestModal({
  open,
  kbId,
  tags,
  onClose,
  initialQuery = "",
}: {
  open: boolean;
  kbId: string | null;
  tags: ReturnType<typeof useApp>["tags"];
  onClose: () => void;
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [result, setResult] = useState<QATestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setTagIds([]);
      setResult(null);
      setError(null);
      setTesting(false);
    }
  }, [open, initialQuery]);

  const run = async () => {
    if (!kbId || !query.trim()) return;
    setTesting(true);
    setError(null);
    try {
      const data = await testQA({ kb_id: kbId, query: query.trim(), tag_ids: tagIds });
      setResult(data);
    } catch (reason) {
      setError((reason as Error).message);
      setResult(null);
    } finally {
      setTesting(false);
    }
  };

  const hit = result?.route === "exact" || result?.route === "fuzzy_bm25";

  return (
    <Modal
      open={open}
      title="QA 层命中测试"
      subtitle="只测试 Redis 精确查找与 BM25 高置信匹配，不触发 RAG 检索"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={run}
            disabled={testing || !query.trim()}
          >
            {testing ? <Spinner size={15} /> : <Icon name="play" size={15} />}
            {testing ? "判定中…" : "运行测试"}
          </button>
        </>
      }
    >
      <div className="qa-test-form">
        <div className="field">
          <label htmlFor="qa-test-query">用户问题</label>
          <textarea
            id="qa-test-query"
            rows={2}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                run();
              }
            }}
            placeholder="输入一个真实用户可能提出的问题…"
          />
          <span className="field-hint">⌘ / Ctrl + Enter 运行</span>
        </div>
        <div className="field">
          <span>标签过滤</span>
          <TagSelector
            tags={tags}
            selected={tagIds}
            onChange={setTagIds}
            emptyHint="当前知识库没有标签，测试范围不受标签限制。"
          />
        </div>
      </div>

      {error ? <ErrorBlock message={error} /> : null}

      {result ? (
        <div className={`qa-test-result ${hit ? "is-hit" : "is-miss"}`}>
          <div className="qa-test-verdict">
            <RouteBadge route={result.route} />
            <strong>
              {result.route === "exact"
                ? "Redis 精确命中"
                : result.route === "fuzzy_bm25"
                  ? "BM25 高置信命中"
                  : "未达到 QA 阈值"}
            </strong>
            <span className="qa-test-confidence">
              置信度 {(result.confidence * 100).toFixed(2)}%
            </span>
            <span className="qa-test-time">{formatDuration(result.elapsed_ms)}</span>
          </div>
          {result.matched_question ? (
            <div className="qa-test-matched">
              <span>命中问题</span>
              <strong>{result.matched_question}</strong>
            </div>
          ) : null}
          {result.answer ? (
            <div className="qa-test-answer">
              <span>返回答案</span>
              <p>{result.answer}</p>
            </div>
          ) : (
            <p className="qa-test-note">
              该问题会继续进入 RAG 的三路召回与父块精排流程。
            </p>
          )}

          {result.candidates.length ? (
            <div className="qa-candidates">
              <div className="section-label">候选问题（软归一化后）</div>
              {result.candidates.slice(0, 8).map((candidate) => (
                <div className="qa-candidate-row" key={candidate.id}>
                  <div className="qa-candidate-main">
                    <span>{candidate.question}</span>
                    <div className="qa-candidate-bar">
                      <span style={{ width: `${Math.min(100, candidate.softmax * 100)}%` }} />
                    </div>
                  </div>
                  <div className="qa-candidate-scores">
                    <span>softmax {(candidate.softmax * 100).toFixed(1)}%</span>
                    <span>BM25 {candidate.score.toFixed(2)}</span>
                    <span>重叠 {candidate.token_overlap.toFixed(2)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {Object.keys(result.diagnostics).length ? (
            <details className="diagnostics">
              <summary>诊断信息</summary>
              <pre>{JSON.stringify(result.diagnostics, null, 2)}</pre>
            </details>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
