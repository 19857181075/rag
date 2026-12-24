import { useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { createKB, deleteKB, updateKB } from "../api/client";
import type { KnowledgeBase } from "../api/types";
import { KBAvatar } from "../components/Badge";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon, type IconName } from "../components/Icons";
import { Modal } from "../components/Modal";
import { colorWithAlpha } from "../components/TagPill";
import {
  EmptyState,
  PageHeader,
  SectionHeading,
  Spinner,
} from "../components/Ui";
import { formatDate, formatNumber } from "../lib/format";
import { useApp } from "../state/AppContext";
import { useToast } from "../state/ToastContext";

const KB_ICON_OPTIONS: { value: string; icon: IconName; label: string }[] = [
  { value: "layers", icon: "knowledge", label: "层叠" },
  { value: "book", icon: "book", label: "手册" },
  { value: "sparkles", icon: "sparkles", label: "智能" },
  { value: "lab", icon: "lab", label: "实验" },
  { value: "database", icon: "database", label: "数据" },
  { value: "archive", icon: "archive", label: "归档" },
];

const KB_COLORS = [
  "#e8552d",
  "#3d6b5e",
  "#b08968",
  "#6b5b95",
  "#2b6cb0",
  "#9c4221",
  "#1f7a6c",
  "#4a5568",
];

interface KBForm {
  name: string;
  description: string;
  color: string;
  icon: string;
}

const EMPTY_FORM: KBForm = {
  name: "",
  description: "",
  color: KB_COLORS[0],
  icon: "layers",
};

export function KnowledgeBasesPage() {
  const { kbs, selectedKbId, selectKb, refreshKBs } = useApp();
  const navigate = useNavigate();
  const toast = useToast();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<KnowledgeBase | null>(null);
  const [form, setForm] = useState<KBForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeBase | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (kb: KnowledgeBase) => {
    setEditing(kb);
    setForm({
      name: kb.name,
      description: kb.description,
      color: kb.color,
      icon: kb.icon,
    });
    setModalOpen(true);
  };

  const submit = async () => {
    const name = form.name.trim();
    if (!name) return;
    setSaving(true);
    try {
      if (editing) {
        await updateKB(editing.id, {
          name,
          description: form.description.trim(),
          color: form.color,
          icon: form.icon,
        });
        await refreshKBs(editing.id);
        toast.success("知识库已更新");
      } else {
        const created = await createKB({
          name,
          description: form.description.trim(),
          color: form.color,
          icon: form.icon,
        });
        await refreshKBs(created.id);
        selectKb(created.id);
        toast.success("知识库已创建，可以开始上传资料");
      }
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
      await deleteKB(deleteTarget.id);
      await refreshKBs();
      toast.success("知识库已删除");
      setDeleteTarget(null);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const enterKb = (kb: KnowledgeBase) => {
    selectKb(kb.id);
    navigate("/documents");
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="知识资产 · Knowledge bases"
        title="知识库"
        description="每个知识库是一块独立的检索边界：文档、标签、问答对和向量集合都按 KB 隔离。"
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Icon name="plus" size={17} /> 新建知识库
          </button>
        }
      />

      <div className="kb-summary-strip">
        <span>
          <strong>{kbs.length}</strong> 个知识库
        </span>
        <span className="dot-separator">·</span>
        <span>
          <strong>
            {kbs.reduce((sum, kb) => sum + kb.ready_document_count, 0)}
          </strong>{" "}
          篇已索引文档
        </span>
        <span className="dot-separator">·</span>
        <span>
          <strong>{kbs.reduce((sum, kb) => sum + kb.qa_count, 0)}</strong> 组问答
        </span>
        <span className="kb-summary-hint">切换知识库会同步切换全站的标签与数据视图</span>
      </div>

      {!kbs.length ? (
        <EmptyState
          icon="knowledge"
          title="还没有知识库"
          description="建议按业务域拆分知识库，例如「产品手册」「售后政策」「内部制度」。标签不能跨库共享。"
          action={
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Icon name="plus" size={17} /> 创建第一个知识库
            </button>
          }
        />
      ) : (
        <div className="kb-grid">
          {kbs.map((kb) => {
            const isCurrent = kb.id === selectedKbId;
            const style = {
              "--kb-accent": kb.color,
              "--kb-accent-soft": colorWithAlpha(kb.color, 0.08),
              "--kb-accent-border": colorWithAlpha(kb.color, 0.24),
            } as CSSProperties;
            return (
              <article
                className={`kb-card ${isCurrent ? "is-current" : ""}`}
                style={style}
                key={kb.id}
              >
                <div className="kb-card-head">
                  <KBAvatar color={kb.color} icon={kb.icon} size="lg" />
                  <div className="kb-card-title">
                    <div className="kb-card-name-row">
                      <h2>{kb.name}</h2>
                      {isCurrent ? <span className="current-chip">当前</span> : null}
                    </div>
                    <p>{kb.description || "暂无描述"}</p>
                  </div>
                  <button
                    type="button"
                    className="icon-button icon-button-sm"
                    title="编辑知识库"
                    aria-label="编辑知识库"
                    onClick={() => openEdit(kb)}
                  >
                    <Icon name="edit" size={16} />
                  </button>
                </div>

                <div className="kb-card-metrics">
                  <div>
                    <strong>{formatNumber(kb.document_count)}</strong>
                    <span>文档</span>
                  </div>
                  <div>
                    <strong>{formatNumber(kb.chunk_count)}</strong>
                    <span>切片</span>
                  </div>
                  <div>
                    <strong>{formatNumber(kb.qa_count)}</strong>
                    <span>问答</span>
                  </div>
                  <div>
                    <strong>{formatNumber(kb.tag_count)}</strong>
                    <span>标签</span>
                  </div>
                </div>

                <div className="kb-card-progress">
                  <div className="kb-card-progress-label">
                    <span>索引就绪度</span>
                    <span>
                      {kb.ready_document_count} / {kb.document_count}
                    </span>
                  </div>
                  <div className="progress-track">
                    <span
                      style={{
                        width: `${
                          kb.document_count
                            ? Math.round(
                                (kb.ready_document_count / kb.document_count) * 100,
                              )
                            : 0
                        }%`,
                        background: kb.color,
                      }}
                    />
                  </div>
                </div>

                <div className="kb-card-foot">
                  <span className="kb-card-date">创建于 {formatDate(kb.created_at)}</span>
                  <div className="kb-card-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger-text"
                      onClick={() => setDeleteTarget(kb)}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => enterKb(kb)}
                    >
                      {isCurrent ? "进入文档库" : "切换并进入"}
                      <Icon name="arrow-right" size={15} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {kbs.length ? (
        <SectionHeading
          title="知识库边界说明"
          hint="删除知识库会一并清理其文档、切片、Milvus collection 数据、问答对和标签，无法恢复。"
        />
      ) : null}

      <Modal
        open={modalOpen}
        title={editing ? "编辑知识库" : "新建知识库"}
        subtitle={
          editing
            ? "修改名称与外观不会影响已有文档和向量"
            : "一个知识库对应一套独立的文档、标签、问答与向量空间"
        }
        onClose={() => setModalOpen(false)}
        size="lg"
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
              {saving ? <Spinner size={15} /> : null}
              {saving ? "保存中…" : editing ? "保存修改" : "创建知识库"}
            </button>
          </>
        }
      >
        <div className="kb-form">
          <div className="field">
            <label htmlFor="kb-name">名称</label>
            <input
              id="kb-name"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder="例如：产品手册"
              maxLength={120}
              autoFocus
            />
            <span className="field-hint">同一时间只能选中一个知识库，可随时在侧栏切换。</span>
          </div>
          <div className="field">
            <label htmlFor="kb-description">描述</label>
            <textarea
              id="kb-description"
              rows={3}
              value={form.description}
              onChange={(event) =>
                setForm({ ...form, description: event.target.value })
              }
              placeholder="这个知识库收录哪些资料、服务哪些场景？"
              maxLength={2000}
            />
          </div>
          <div className="field">
            <span>图标</span>
            <div className="option-grid">
              {KB_ICON_OPTIONS.map((option) => (
                <button
                  type="button"
                  key={option.value}
                  className={`option-tile ${
                    form.icon === option.value ? "is-active" : ""
                  }`}
                  onClick={() => setForm({ ...form, icon: option.value })}
                >
                  <Icon name={option.icon} size={20} />
                  <span>{option.label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>主题色</span>
            <div className="color-row">
              {KB_COLORS.map((color) => (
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
          <div className="kb-preview" style={{ "--kb-accent": form.color } as CSSProperties}>
            <KBAvatar color={form.color} icon={form.icon} />
            <div>
              <strong>{form.name.trim() || "知识库名称"}</strong>
              <span>{form.description.trim() || "知识库描述会显示在这里"}</span>
            </div>
            <span className="current-chip">预览</span>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`删除「${deleteTarget?.name ?? ""}」？`}
        description={
          <>
            该库下的 <strong>{deleteTarget?.document_count ?? 0}</strong> 篇文档、
            <strong>{deleteTarget?.qa_count ?? 0}</strong> 组问答对、
            <strong>{deleteTarget?.tag_count ?? 0}</strong> 个标签以及全部 Milvus
            向量都会永久删除。此操作不可撤销。
          </>
        }
        confirmLabel="删除知识库"
        danger
        busy={deleteBusy}
        onConfirm={submitDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
