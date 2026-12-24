import { useEffect, useState } from "react";
import { getHealth, getPublicConfig, warmupModels } from "../api/client";
import type {
  HealthComponent,
  HealthResponse,
  HealthStatus,
  PublicConfig,
} from "../api/types";
import { Icon, type IconName } from "../components/Icons";
import {
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  Spinner,
} from "../components/Ui";
import { formatDate, formatDuration } from "../lib/format";
import { useToast } from "../state/ToastContext";

const COMPONENT_ICONS: Record<string, IconName> = {
  MySQL: "database",
  Redis: "zap",
  MinIO: "archive",
  Milvus: "layers",
  "Model Service": "sparkles",
  LLM: "chat",
  MinerU: "file",
};

const STATUS_LABELS: Record<HealthStatus, string> = {
  ok: "运行正常",
  degraded: "降级运行",
  down: "不可用",
  disabled: "未启用",
};

const ENDPOINTS = [
  { label: "Web / API", url: "http://localhost:8000", note: "雨涛知识库应用入口" },
  { label: "API 文档", url: "http://localhost:8000/docs", note: "FastAPI Swagger" },
  { label: "MinIO 控制台", url: "http://localhost:9001", note: "原始文件与解析产物，可溯源" },
  { label: "Adminer", url: "http://localhost:8080", note: "启动 tools profile 后可用" },
];

export function SettingsPage() {
  const toast = useToast();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [warming, setWarming] = useState(false);

  const load = (showLoading = false, notify = false) => {
    if (showLoading) setLoading(true);
    if (notify) setRefreshing(true);
    Promise.all([getHealth(), getPublicConfig()])
      .then(([healthData, configData]) => {
        setHealth(healthData);
        setConfig(configData);
        setError(null);
        if (notify) toast.success("运行状态已刷新");
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => {
        setLoading(false);
        setRefreshing(false);
      });
  };

  useEffect(() => {
    load(true);
    const timer = window.setInterval(() => load(false), 20_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const warmup = async () => {
    setWarming(true);
    try {
      const result = await warmupModels();
      if (result.ok) {
        toast.success(`模型预热完成：${result.detail}`);
      } else {
        toast.error(`模型预热失败：${result.detail}`);
      }
      load(false);
    } catch (reason) {
      toast.error((reason as Error).message);
    } finally {
      setWarming(false);
    }
  };

  const okCount = health?.components.filter((item) => item.status === "ok").length ?? 0;
  const requiredDown =
    health?.components.filter(
      (item) =>
        ["MySQL", "Redis", "MinIO", "Milvus", "Model Service"].includes(item.name) &&
        item.status !== "ok",
    ) ?? [];

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统 · Runtime"
        title="运行状态"
        description="本地 Docker 依赖、模型服务与检索参数的实时视图。页面每 20 秒自动刷新。"
        actions={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => load(false, true)}
              disabled={refreshing}
            >
              {refreshing ? <Spinner size={15} /> : <Icon name="refresh" size={16} />}
              刷新状态
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={warmup}
              disabled={warming}
            >
              {warming ? <Spinner size={15} /> : <Icon name="zap" size={16} />}
              {warming ? "预热中…" : "预热模型"}
            </button>
          </>
        }
      />

      {error ? <ErrorBlock message={error} onRetry={() => load(true)} /> : null}
      {loading && !health ? <LoadingBlock text="正在检查本地组件…" /> : null}

      {health ? (
        <>
          <section
            className={`panel status-hero ${
              health.status === "ok" ? "is-ok" : "is-degraded"
            }`}
          >
            <div className="status-hero-main">
              <span className="status-hero-icon">
                <Icon
                  name={health.status === "ok" ? "check-circle" : "alert"}
                  size={28}
                />
              </span>
              <div>
                <p className="eyebrow">Overall health</p>
                <h2>
                  {health.status === "ok" ? "所有核心组件运行正常" : "部分组件需要关注"}
                </h2>
                <p>
                  {health.app_name} v{health.version} · {health.environment} ·{" "}
                  {okCount}/{health.components.length} 个组件在线
                </p>
              </div>
            </div>
            <div className="status-hero-meta">
              <span>
                <Icon name="clock" size={15} />
                {formatDate(health.timestamp)}
              </span>
              {requiredDown.length ? (
                <span className="status-hero-warning">
                  {requiredDown.map((item) => item.name).join("、")} 不可用
                </span>
              ) : (
                <span className="status-hero-ok">核心依赖完整</span>
              )}
            </div>
          </section>

          <section>
            <div className="section-heading">
              <div>
                <h2>组件状态</h2>
                <p>
                  MySQL、Redis、MinIO、Milvus 与模型服务为必需依赖；LLM 未配置时使用抽取式降级回答。
                </p>
              </div>
            </div>
            <div className="component-grid">
              {health.components.map((component) => (
                <ComponentCard component={component} key={component.name} />
              ))}
            </div>
          </section>

          <div className="settings-grid">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Configuration</p>
                  <h2>检索参数</h2>
                </div>
                <span className="subtle-badge">环境变量驱动</span>
              </div>
              {config ? (
                <div className="config-table">
                  <ConfigRow
                    label="QA 高置信阈值"
                    value={`${(config.qa_fuzzy_threshold * 100).toFixed(0)}% softmax`}
                    hint="BM25 得分 softmax 归一化后判定"
                  />
                  <ConfigRow
                    label="RRF 常数 k"
                    value={String(config.rrf_k)}
                    hint="Milvus 内部融合与父块外层融合"
                  />
                  <ConfigRow
                    label="父块候选上限"
                    value={String(config.parent_top_k)}
                    hint="去重后进入 reranker 的父块数量"
                  />
                  <ConfigRow
                    label="精排阈值 / 启用"
                    value={`${config.rerank_threshold.toFixed(2)} · ${
                      config.rerank_enabled ? "开启" : "关闭"
                    }`}
                    hint="低于阈值的父块不会进入提示词"
                  />
                  <ConfigRow
                    label="父块 / 子块大小"
                    value={`${config.parent_chunk_size} / ${config.child_chunk_size} 字`}
                    hint="Markdown 标题优先，中文文本二次切分"
                  />
                  <ConfigRow
                    label="解析器模式"
                    value={config.parser_mode}
                    hint="auto 优先 MinerU，失败自动降级 PyMuPDF"
                  />
                  <ConfigRow
                    label="Embedding 模型"
                    value={config.embedding_model}
                    hint={`Milvus collection：${config.milvus_collection}`}
                  />
                  <ConfigRow
                    label="Reranker 模型"
                    value={config.reranker_model}
                    hint={config.rerank_enabled ? "BGE reranker-v2-m3" : "当前已关闭"}
                  />
                  <ConfigRow
                    label="LLM"
                    value={
                      config.llm_configured
                        ? config.llm_model || "已配置"
                        : "未配置（抽取式回答）"
                    }
                    hint={
                      config.llm_configured
                        ? "OpenAI 兼容流式接口"
                        : "在 .env 中设置 LLM_API_KEY / LLM_MODEL 后重启 app"
                    }
                  />
                </div>
              ) : (
                <p className="field-hint">配置加载中…</p>
              )}
            </section>

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Local ports</p>
                  <h2>本地服务入口</h2>
                </div>
                <span className="subtle-badge">仅本机</span>
              </div>
              <div className="endpoint-list">
                {ENDPOINTS.map((endpoint) => (
                  <a
                    className="endpoint-row"
                    href={endpoint.url}
                    target="_blank"
                    rel="noreferrer"
                    key={endpoint.label}
                  >
                    <span className="endpoint-icon">
                      <Icon name="external" size={16} />
                    </span>
                    <span className="endpoint-main">
                      <strong>{endpoint.label}</strong>
                      <small>{endpoint.note}</small>
                    </span>
                    <code>{endpoint.url.replace("http://", "")}</code>
                  </a>
                ))}
              </div>
              <div className="endpoint-more">
                <span>MySQL · 3306</span>
                <span>Redis · 6379</span>
                <span>Milvus · 19530</span>
                <span>MinIO · 9000 / 9001</span>
                <span>Model · 8002</span>
                <span>MinerU · 8001（可选）</span>
              </div>
              <p className="field-hint">
                基础组件默认只绑定 127.0.0.1，端口可在 <code>.env</code> 中调整。
              </p>
            </section>
          </div>

          <section className="panel checklist-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Go-live checklist</p>
                <h2>让系统达到最佳状态</h2>
              </div>
            </div>
            <div className="checklist">
              <ChecklistItem
                done={config?.llm_configured ?? false}
                title="配置 LLM"
                body="在 .env 设置 LLM_BASE_URL、LLM_API_KEY 与 LLM_MODEL，重启 app 后回答将由大模型流式生成。"
              />
              <ChecklistItem
                done={health.components.find((item) => item.name === "MinerU")?.status === "ok"}
                title="启用 MinerU 解析"
                body="执行 docker compose --profile mineru up -d --build mineru，并在 .env 将 PARSER_MODE 设为 auto。"
              />
              <ChecklistItem
                done={
                  health.components.find((item) => item.name === "Model Service")?.status ===
                  "ok"
                }
                title="预热 BGE-M3 与 reranker"
                body="首次请求需要下载并加载模型。点击右上角「预热模型」，避免首个问题等待过久。"
              />
              <ChecklistItem
                done={Boolean(config?.rerank_enabled)}
                title="保持 reranker 开启"
                body="父块精排是控制幻觉的关键闸门；CPU 环境可适当调低 batch size。"
              />
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}

function ComponentCard({ component }: { component: HealthComponent }) {
  return (
    <article className={`component-card health-${component.status}`}>
      <div className="component-head">
        <span className="component-icon">
          <Icon name={COMPONENT_ICONS[component.name] ?? "server"} size={19} />
        </span>
        <div>
          <strong>{component.name}</strong>
          <span className="component-status">
            <span className={`health-dot health-${component.status}`} />
            {STATUS_LABELS[component.status]}
          </span>
        </div>
        <span className="component-latency">
          {component.latency_ms === null
            ? "—"
            : formatDuration(component.latency_ms)}
        </span>
      </div>
      <p className="component-detail" title={component.detail}>
        {component.detail || "无详细信息"}
      </p>
    </article>
  );
}

function ConfigRow({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="config-row">
      <div>
        <strong>{label}</strong>
        <small>{hint}</small>
      </div>
      <code>{value}</code>
    </div>
  );
}

function ChecklistItem({
  done,
  title,
  body,
}: {
  done: boolean;
  title: string;
  body: string;
}) {
  return (
    <div className={`checklist-item ${done ? "is-done" : ""}`}>
      <span className="checklist-icon">
        <Icon name={done ? "check" : "arrow-right"} size={15} />
      </span>
      <div>
        <strong>{title}</strong>
        <p>{body}</p>
      </div>
      <span className="checklist-state">{done ? "已完成" : "待处理"}</span>
    </div>
  );
}
