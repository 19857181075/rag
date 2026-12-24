import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getHealth, getPublicConfig, getStats } from "../api/client";
import type { DashboardStats, HealthResponse, PublicConfig } from "../api/types";
import { KBAvatar, StatusBadge } from "../components/Badge";
import { Icon } from "../components/Icons";
import { ErrorBlock, LoadingBlock, PageHeader } from "../components/Ui";
import {
  formatBytes,
  formatNumber,
  formatRelative,
  ROUTE_LABELS,
} from "../lib/format";
import { useApp } from "../state/AppContext";

const ROUTE_ORDER = ["exact", "fuzzy_bm25", "rag", "unknown"];
const ROUTE_COLORS: Record<string, string> = {
  exact: "#3d6b5e",
  fuzzy_bm25: "#b08968",
  rag: "#e8552d",
  unknown: "#9aa29e",
};

export function DashboardPage() {
  const { kbs, selectedKb, selectKb } = useApp();
  const navigate = useNavigate();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = (showLoading = false) => {
    if (showLoading) setLoading(true);
    Promise.all([getStats(), getHealth(), getPublicConfig()])
      .then(([statsData, healthData, configData]) => {
        setStats(statsData);
        setHealth(healthData);
        setConfig(configData);
        setError(null);
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load(true);
    const timer = window.setInterval(() => load(false), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const routeTotal = stats
    ? ROUTE_ORDER.reduce((sum, route) => sum + (stats.route_breakdown[route] ?? 0), 0)
    : 0;

  const openSession = (sessionId: string, kbId: string) => {
    if (kbId !== selectedKb?.id) selectKb(kbId);
    navigate(`/chat/${sessionId}`);
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="工作台 · Overview"
        title="知识，被看见才算数。"
        description="用标签组织文档与高频问答，让每一次提问先走最短路径，再进入混合检索。"
        actions={
          <>
            <Link to="/retrieval" className="btn btn-ghost">
              <Icon name="lab" size={17} /> 检索实验室
            </Link>
            <Link to="/chat" className="btn btn-primary">
              <Icon name="sparkles" size={17} /> 开始提问
            </Link>
          </>
        }
      />

      {!kbs.length && !loading ? (
        <section className="onboarding-card">
          <div className="onboarding-copy">
            <span className="eyebrow">从这里开始</span>
            <h2>先建一个知识库，再给内容贴上标签</h2>
            <p>
              标签是检索的第一层边界：文档和问答对共享同一套 KB 级标签，
              提问时勾选标签即可把召回范围缩小到相关材料。
            </p>
          </div>
          <div className="onboarding-steps">
            <div className="onboarding-step">
              <span>01</span>
              <strong>新建知识库</strong>
              <p>按业务域拆分，例如“产品手册”或“售后政策”。</p>
            </div>
            <div className="onboarding-step">
              <span>02</span>
              <strong>上传并标注</strong>
              <p>PDF 经 MinerU 解析，文档与 QA 各自挂标签。</p>
            </div>
            <div className="onboarding-step">
              <span>03</span>
              <strong>提问与验证</strong>
              <p>用检索实验室观察每个环节的候选与得分。</p>
            </div>
          </div>
          <Link className="btn btn-primary" to="/knowledge-bases">
            <Icon name="plus" size={17} /> 创建第一个知识库
          </Link>
        </section>
      ) : null}

      {error ? <ErrorBlock message={error} onRetry={() => load(true)} /> : null}
      {loading && !stats ? <LoadingBlock text="正在汇总知识库状态…" /> : null}

      {stats ? (
        <>
          <section className="stat-grid">
            <div className="stat-card stat-card-ink">
              <div className="stat-card-head">
                <span className="stat-icon">
                  <Icon name="documents" size={19} />
                </span>
                <span className="stat-label">文档</span>
              </div>
              <strong className="stat-value">{formatNumber(stats.document_count)}</strong>
              <p className="stat-caption">
                {formatNumber(stats.ready_document_count)} 已索引
                {stats.processing_document_count
                  ? ` · ${stats.processing_document_count} 处理中`
                  : ""}
              </p>
            </div>
            <div className="stat-card">
              <div className="stat-card-head">
                <span className="stat-icon">
                  <Icon name="layers" size={19} />
                </span>
                <span className="stat-label">知识切片</span>
              </div>
              <strong className="stat-value">{formatNumber(stats.chunk_count)}</strong>
              <p className="stat-caption">
                归并为 {formatNumber(stats.parent_count)} 个父块
              </p>
            </div>
            <div className="stat-card">
              <div className="stat-card-head">
                <span className="stat-icon">
                  <Icon name="qa" size={19} />
                </span>
                <span className="stat-label">高频问答</span>
              </div>
              <strong className="stat-value">{formatNumber(stats.qa_count)}</strong>
              <p className="stat-caption">
                累计命中 {formatNumber(stats.total_hits)} 次
              </p>
            </div>
            <div className="stat-card">
              <div className="stat-card-head">
                <span className="stat-icon">
                  <Icon name="tags" size={19} />
                </span>
                <span className="stat-label">标签 / 知识库</span>
              </div>
              <strong className="stat-value">
                {formatNumber(stats.tag_count)}
                <span className="stat-value-suffix"> / {formatNumber(stats.kb_count)}</span>
              </strong>
              <p className="stat-caption">
                {formatBytes(stats.storage_bytes)} 原始资料 · {formatNumber(stats.session_count)} 个会话
              </p>
            </div>
          </section>

          <div className="dashboard-grid">
            <section className="panel pipeline-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Retrieval ladder</p>
                  <h2>分层检索链路</h2>
                </div>
                <span className="subtle-badge">实时配置</span>
              </div>
              <div className="pipeline">
                <div className="pipeline-step">
                  <span className="pipeline-index">01</span>
                  <div>
                    <h3>Redis 精确命中</h3>
                    <p>标准化问题直出答案，零模型调用。</p>
                    <span className="mono-chip">exact lookup</span>
                  </div>
                </div>
                <div className="pipeline-step">
                  <span className="pipeline-index">02</span>
                  <div>
                    <h3>BM25 高置信兜底</h3>
                    <p>jieba 分词，softmax 置信度需达到阈值。</p>
                    <span className="mono-chip">
                      softmax ≥ {config?.qa_fuzzy_threshold ?? 0.9}
                    </span>
                  </div>
                </div>
                <div className="pipeline-step">
                  <span className="pipeline-index">03</span>
                  <div>
                    <h3>三路并发召回</h3>
                    <p>原始问题、假设性问题、子查询同时进入混合检索。</p>
                    <span className="mono-chip">
                      BGE-M3 · RRF k={config?.rrf_k ?? 60}
                    </span>
                  </div>
                </div>
                <div className="pipeline-step">
                  <span className="pipeline-index">04</span>
                  <div>
                    <h3>父块精排</h3>
                    <p>去重到父块，reranker 分数达标后才交给 LLM。</p>
                    <span className="mono-chip">
                      score ≥ {config?.rerank_threshold ?? 0.62}
                    </span>
                  </div>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Last 7 days</p>
                  <h2>回答路由分布</h2>
                </div>
                <span className="panel-total">{formatNumber(routeTotal)}</span>
              </div>
              {routeTotal ? (
                <div className="route-bars">
                  {ROUTE_ORDER.map((route) => {
                    const count = stats.route_breakdown[route] ?? 0;
                    const ratio = routeTotal ? Math.round((count / routeTotal) * 100) : 0;
                    return (
                      <div className="route-bar-row" key={route}>
                        <div className="route-bar-label">
                          <span
                            className="legend-dot"
                            style={{ background: ROUTE_COLORS[route] }}
                          />
                          <span>{ROUTE_LABELS[route] ?? route}</span>
                          <strong>{count}</strong>
                        </div>
                        <div className="route-bar-track">
                          <span
                            className="route-bar-fill"
                            style={{
                              width: `${Math.max(ratio, count ? 3 : 0)}%`,
                              background: ROUTE_COLORS[route],
                            }}
                          />
                        </div>
                        <span className="route-bar-percent">{ratio}%</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mini-empty">
                  <Icon name="chat" size={24} />
                  <p>还没有问答记录。完成一次提问后，这里会显示各路由的命中比例。</p>
                  <Link className="text-button" to="/chat">
                    去问第一个问题 →
                  </Link>
                </div>
              )}
              <div className="panel-footnote">
                <span>父块上限 {config?.parent_top_k ?? 30}</span>
                <span>子块 {config?.child_chunk_size ?? 420} 字</span>
                <span>{config?.llm_configured ? `LLM · ${config.llm_model}` : "抽取式降级"}</span>
              </div>
            </section>
          </div>

          <div className="dashboard-grid dashboard-grid-lower">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Recent</p>
                  <h2>最近文档</h2>
                </div>
                <Link to="/documents" className="text-link">
                  全部文档 <Icon name="arrow-right" size={14} />
                </Link>
              </div>
              {stats.recent_documents.length ? (
                <div className="recent-list">
                  {stats.recent_documents.map((doc) => (
                    <Link
                      to={`/documents/${doc.id}`}
                      className="recent-row"
                      key={doc.id}
                    >
                      <span className="recent-file-icon">
                        <Icon name="file" size={17} />
                      </span>
                      <span className="recent-main">
                        <strong>{doc.title}</strong>
                        <small>{formatRelative(doc.created_at)}</small>
                      </span>
                      {doc.status === "processing" ? (
                        <span className="progress-chip">{doc.progress}%</span>
                      ) : (
                        <StatusBadge status={doc.status} />
                      )}
                    </Link>
                  ))}
                </div>
              ) : (
                <div className="mini-empty">
                  <Icon name="upload" size={24} />
                  <p>还没有文档。上传 PDF，系统会自动解析、切片并写入向量库。</p>
                  <Link className="text-button" to="/documents">
                    上传第一份资料 →
                  </Link>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Conversations</p>
                  <h2>最近会话</h2>
                </div>
                <Link to="/chat" className="text-link">
                  去问答 <Icon name="arrow-right" size={14} />
                </Link>
              </div>
              {stats.recent_sessions.length ? (
                <div className="recent-list">
                  {stats.recent_sessions.map((session) => {
                    const kb = kbs.find((item) => item.id === session.kb_id);
                    return (
                      <button
                        type="button"
                        className="recent-row recent-row-button"
                        key={session.id}
                        onClick={() => openSession(session.id, session.kb_id)}
                      >
                        <span className="recent-file-icon">
                          <Icon name="chat" size={17} />
                        </span>
                        <span className="recent-main">
                          <strong>{session.title}</strong>
                          <small>
                            {kb?.name ?? "知识库"} · {session.message_count} 条消息
                          </small>
                        </span>
                        <span className="recent-time">
                          {formatRelative(session.updated_at)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="mini-empty">
                  <Icon name="sparkles" size={24} />
                  <p>提问会保留上下文和检索引用，方便回看证据链。</p>
                  <Link className="text-button" to="/chat">
                    打开问答工作台 →
                  </Link>
                </div>
              )}
            </section>
          </div>

          <section className="panel system-strip">
            <div className="system-strip-head">
              <div>
                <p className="eyebrow">Local stack</p>
                <h2>本地组件</h2>
              </div>
              <Link to="/settings" className="text-link">
                查看运行状态 <Icon name="arrow-right" size={14} />
              </Link>
            </div>
            <div className="system-components">
              {(health?.components ?? []).map((component) => (
                <div className="system-component" key={component.name}>
                  <span className={`health-dot health-${component.status}`} />
                  <div>
                    <strong>{component.name}</strong>
                    <small>
                      {component.status === "ok"
                        ? `${component.latency_ms ?? 0} ms`
                        : component.status === "disabled"
                          ? "未启用"
                          : component.status === "degraded"
                            ? "降级"
                            : "离线"}
                    </small>
                  </div>
                </div>
              ))}
              {!health ? <span className="field-hint">正在读取组件状态…</span> : null}
            </div>
            {selectedKb ? (
              <div className="selected-kb-strip">
                <KBAvatar color={selectedKb.color} icon={selectedKb.icon} size="sm" />
                <span>
                  当前工作区：<strong>{selectedKb.name}</strong>
                </span>
                <span className="dot-separator">·</span>
                <span>{selectedKb.tag_count} 个标签</span>
                <Link to="/documents" className="text-link">
                  继续整理
                </Link>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
