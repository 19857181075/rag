import { useMemo, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { createTag, deleteTag, updateTag } from "../api/client";
import type { Tag } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icons";
import { Modal } from "../components/Modal";
import { colorWithAlpha } from "../components/TagPill";
import {
  EmptyState,
  PageHeader,
  Spinner,
} from "../components/Ui";
import { formatDate, formatNumber } from "../lib/format";
import { useApp } from "../state/AppContext";
import { useToast } from "../state/ToastContext";

const TAG_COLORS = [
  "#3d6b5e",
  "#e8552d",
  "#6b5b95",
  "#b08968",
  "#2b6cb0",
  "#9c4221",
  "#1f7a6c",
  "#8a4b6e",
  "#4a5568",
];

interface TagForm {
  name: string;
  description: string;
  color: string;
}

const EMPTY_FORM: TagForm = {
  name: "",
  description: "",
  color: TAG_COLORS[0],
};

export function TagsPage() {
  const { selectedKb, selectedKbId, tags, loadingTags, refreshTags, refreshKBs } =
    useApp();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Tag | null>(null);
  const [form, setForm] = useState<TagForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Tag | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const items = keyword
      ? tags.filter(
          (tag) =>
            tag.name.toLowerCase().includes(keyword) ||
            tag.description.toLowerCase().includes(keyword),
        )
      : tags;
    return [...items].sort(
      (a, b) => b.usage_count - a.usage_count || a.name.localeCompare(b.name),
    );
  }, [tags, search]);

  const usedCount = tags.filter((tag) => tag.usage_count > 0).length;
  const totalLinks = tags.reduce((sum, tag) => sum + tag.usage_count, 0);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (tag: Tag) => {
    setEditing(tag);
    setForm({ name: tag.name, description: tag.description, color: tag.color });
    setModalOpen(true);
  };

  const submit = async () => {
    if (!selectedKbId || !form.name.trim()) return;
    setSaving(true);
    try {
      if (editing) {
        await updateTag(editing.id, {
          name: form.name.trim(),
          description: form.description.trim(),
          color: form.color,
        });
        toast.success("标签已更新");
      } else {
        await createTag({
          kb_id: selectedKbId,
          name: form.name.trim(),
          description: form.description.trim(),
          color: form.color,
        });
        toast.success("标签已创建");
      }
      await refreshTags();
      refreshKBs().catch(() => undefined);
      setModalOpen(false);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteTag(deleteTarget.id);
      toast.success("标签已删除");
      setDeleteTarget(null);
      await refreshTags();
      refreshKBs().catch(() => undefined);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  if (!selectedKb) {
    return (
      <div className="page">
        <PageHeader
          eyebrow="知识资产 · Tags"
          title="标签体系"
          description="标签是文档与问答对的共享分类，也是检索的第一层收窄条件。"
        />
        <EmptyState
          icon="knowledge"
          title="请选择或创建知识库"
          description="标签以知识库为边界，不同知识库之间不能共享同名标签。"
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
        eyebrow="知识资产 · Tags"
        title="标签体系"
        description={`「${selectedKb.name}」的文档与问答对共享这套标签。检索时勾选多个标签按照「任一匹配」收窄候选。`}
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Icon name="plus" size={17} /> 新建标签
          </button>
        }
      />

      <div className="tag-summary-grid">
        <div className="tag-summary-card">
          <span className="tag-summary-icon">
            <Icon name="tags" size={19} />
          </span>
          <div>
            <strong>{formatNumber(tags.length)}</strong>
            <span>标签总数</span>
          </div>
        </div>
        <div className="tag-summary-card">
          <span className="tag-summary-icon">
            <Icon name="check-circle" size={19} />
          </span>
          <div>
            <strong>{formatNumber(usedCount)}</strong>
            <span>已挂载标签</span>
          </div>
        </div>
        <div className="tag-summary-card">
          <span className="tag-summary-icon">
            <Icon name="hash" size={19} />
          </span>
          <div>
            <strong>{formatNumber(totalLinks)}</strong>
            <span>累计标注次数</span>
          </div>
        </div>
        <div className="tag-rule-card">
          <Icon name="info" size={17} />
          <p>
            只修改标签名称或颜色不会触发向量重建；删除标签会解除它与文档、问答对的关联，
            并让 QA 缓存失效。
          </p>
        </div>
      </div>

      <div className="filter-bar">
        <div className="search-box">
          <Icon name="search" size={16} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索标签名称或描述…"
            aria-label="搜索标签"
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
        <span className="filter-count">
          {search ? `${filtered.length} / ${tags.length} 个标签` : `${tags.length} 个标签`}
        </span>
      </div>

      {loadingTags && !tags.length ? (
        <div className="loading-block">
          <Spinner size={22} /> <span>正在读取标签…</span>
        </div>
      ) : null}

      {!loadingTags && !tags.length ? (
        <EmptyState
          icon="tags"
          title="还没有标签"
          description="先建立几个稳定的分类（如「产品」「售后」「API」），上传文档和录入问答时即可挂载。"
          action={
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Icon name="plus" size={17} /> 创建第一个标签
            </button>
          }
        />
      ) : null}

      {filtered.length ? (
        <div className="tag-grid">
          {filtered.map((tag) => {
            const style = {
              "--tag-color": tag.color,
              "--tag-bg": colorWithAlpha(tag.color, 0.07),
              "--tag-border": colorWithAlpha(tag.color, 0.2),
            } as CSSProperties;
            return (
              <article className="tag-card" style={style} key={tag.id}>
                <div className="tag-card-head">
                  <span className="tag-card-dot" />
                  <h3>{tag.name}</h3>
                  {tag.usage_count === 0 ? (
                    <span className="unused-chip">未使用</span>
                  ) : null}
                  <div className="tag-card-actions">
                    <button
                      type="button"
                      className="icon-button icon-button-sm"
                      title="编辑标签"
                      aria-label="编辑标签"
                      onClick={() => openEdit(tag)}
                    >
                      <Icon name="edit" size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button icon-button-sm is-danger"
                      title="删除标签"
                      aria-label="删除标签"
                      onClick={() => setDeleteTarget(tag)}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </div>
                <p className="tag-card-description">
                  {tag.description || "暂无描述"}
                </p>
                <div className="tag-card-usage">
                  <span>
                    <Icon name="documents" size={14} />
                    {tag.document_count} 篇文档
                  </span>
                  <span>
                    <Icon name="qa" size={14} />
                    {tag.qa_count} 组问答
                  </span>
                  <span className="tag-card-total">{tag.usage_count} 次引用</span>
                </div>
                <div className="tag-card-foot">
                  <span>创建于 {formatDate(tag.created_at)}</span>
                  <span className="tag-color-code">{tag.color.toUpperCase()}</span>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {tags.length && !filtered.length ? (
        <div className="mini-empty">
          <Icon name="search" size={24} />
          <p>没有匹配「{search}」的标签。</p>
        </div>
      ) : null}

      <Modal
        open={modalOpen}
        title={editing ? "编辑标签" : "新建标签"}
        subtitle="标签名称在同一个知识库内唯一"
        onClose={() => setModalOpen(false)}
        closeOnBackdrop={!saving}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setModalOpen(false)}
              disabled={saving}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={submit}
              disabled={saving || !form.name.trim()}
            >
              {saving ? "保存中…" : editing ? "保存修改" : "创建标签"}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="tag-name">标签名称</label>
          <input
            id="tag-name"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            placeholder="例如：售后政策"
            maxLength={60}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="tag-description">描述</label>
          <textarea
            id="tag-description"
            rows={3}
            value={form.description}
            onChange={(event) =>
              setForm({ ...form, description: event.target.value })
            }
            placeholder="这个标签覆盖哪些内容？帮助团队保持一致的使用方式。"
            maxLength={500}
          />
          <span className="field-hint">
            建议一个标签只表达一个维度，避免「售后且紧急且重要」这类复合标签。
          </span>
        </div>
        <div className="field">
          <span>颜色</span>
          <div className="color-row">
            {TAG_COLORS.map((color) => (
              <button
                type="button"
                key={color}
                className={`color-swatch ${
                  form.color.toLowerCase() === color.toLowerCase() ? "is-active" : ""
                }`}
                style={{ background: color }}
                onClick={() => setForm({ ...form, color })}
                aria-label={`选择颜色 ${color}`}
              >
                {form.color.toLowerCase() === color.toLowerCase() ? (
                  <Icon name="check" size={14} />
                ) : null}
              </button>
            ))}
            <label className="color-custom" title="自定义颜色">
              <input
                type="color"
                value={form.color}
                onChange={(event) => setForm({ ...form, color: event.target.value })}
              />
              <Icon name="plus" size={14} />
            </label>
            <span className="color-value">{form.color.toUpperCase()}</span>
          </div>
        </div>
        <div className="tag-preview">
          <span
            className="tag-preview-pill"
            style={{
              color: form.color,
              background: colorWithAlpha(form.color, 0.1),
              borderColor: colorWithAlpha(form.color, 0.28),
            }}
          >
            <span className="tag-dot" style={{ background: form.color }} />
            {form.name.trim() || "标签预览"}
          </span>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`删除标签「${deleteTarget?.name ?? ""}」？`}
        description={
          <>
            该标签正被 <strong>{deleteTarget?.document_count ?? 0}</strong> 篇文档和{" "}
            <strong>{deleteTarget?.qa_count ?? 0}</strong> 组问答对使用。删除后会解除全部关联，
            但不会删除文档或问答本身。此操作不可撤销。
          </>
        }
        confirmLabel="删除标签"
        danger
        busy={deleteBusy}
        onConfirm={submitDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
