import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getPublicConfig, inspectRetrieval } from "../api/client";
import type {
  QueryVariant,
  RetrievalCandidate,
  RetrievalInspection,
  RetrievalSource,
  RetrievalTrace,
} from "../api/types";
import { RouteBadge } from "../components/Badge";
import { Icon } from "../components/Icons";
import { TagPill, TagSelector } from "../components/TagPill";
import {
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  Spinner,
} from "../components/Ui";
import { formatDuration, formatNumber, truncate } from "../lib/format";
import { useApp } from "../state/AppContext";

const EXAMPLES = [
  "如何申请退款？",
  "产品支持哪些部署方式？",
  "售后服务的响应时间是多少？",
  "接口调用失败应该怎么排查？",
];

const VARIANT_LABELS: Record<string, string> = {
  original: "原始问题",
  hypothetical: "假设性问题",
  sub_query: "子查询",
};

function score(value: number | null | undefined, digits = 3): string {
  return value === null || value === undefined ? "—" : value.toFixed(digits);
}

export function RetrievalLabPage() {
  const { selectedKb, selectedKbId, tags } = useApp();
  const [query, setQuery] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [includeQa, setIncludeQa] = useState(true);
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  const [onlyAccepted, setOnlyAccepted] = useState(false);
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [inspection, setInspection] = useState<RetrievalInspection | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qaThreshold, setQaThreshold] = useState(0.9);
  const [rrfK, setRrfK] = useState(60);

  useEffect(() => {
    getPublicConfig()
      .then((config) => {
        setQaThreshold(config.qa_fuzzy_threshold);
        setRrfK(config.rrf_k);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setInspection(null);
    setError(null);
    setTagIds([]);
  }, [selectedKbId]);

  const run = async () => {
    if (!selectedKbId || !query.trim()) return;
    setRunning(true);
    setError(null);
    try {
      const result = await inspectRetrieval({
        kb_id: selectedKbId,
        query: query.trim(),
        tag_ids: tagIds,
        include_qa: includeQa,
      });
      setInspection(result);
      setShowAllCandidates(false);
    } catch (reason) {
      setError((reason as Error).message);
      setInspection(null);
    } finally {
      setRunning(false);
    }
  };

  const toggleTag = (tagId: string) => {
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
          eyebrow="工作台 · Retrieval lab"
          title="检索实验室"
          description="逐层观察 QA 拦截、查询改写、混合召回、RRF 融合与重排的完整证据链。"
        />
        <EmptyState
          icon="knowledge"
          title="请选择或创建知识库"
          description="检索实验必须针对一个具体的知识库执行。"
          action={
            <Link to="/knowledge-bases" className="btn btn-primary">
              管理知识库
            </Link>
          }
        />
      </div>
    );
  }

  const trace = inspection?.retrieval?.trace ?? null;
  const retrieval = inspection?.retrieval ?? null;
  const sources = retrieval?.sources ?? [];
  const variants = retrieval?.queries ?? [];
  const qa = inspection?.qa ?? null;
  const candidates = trace?.candidates ?? [];
  const visibleCandidates = candidates
    .filter((candidate) => !onlyAccepted || candidate.accepted)
    .slice(0, showAllCandidates ? candidates.length : 12);
  const qaHit = qa?.route === "exact" || qa?.route === "fuzzy_bm25";

  return (
    <div className="page">
      <PageHeader
        eyebrow="工作台 · Retrieval lab"
        title="检索实验室"
        description={`针对「${selectedKb.name}」执行一次完整查询，检查每个阶段的候选与分数。实验不会写入会话记录。`}
        actions={
          <span className="lab-environment">
            <span className="health-dot health-ok" />
            BGE-M3 · hybrid + RRF + rerank
          </span>
        }
      />

      <section className="panel lab-query-panel">
        <div className="lab-query-main">
          <div className="lab-query-box">
            <Icon name="search" size={20} />
            <textarea
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  run();
                }
              }}
              rows={1}
              placeholder="输入一个自然语言问题，Enter 运行，Shift + Enter 换行…"
              aria-label="检索查询"
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={run}
              disabled={running || !query.trim()}
            >
              {running ? <Spinner size={15} /> : <Icon name="play" size={16} />}
              {running ? "检索中…" : "运行检索"}
            </button>
          </div>
          <div className="lab-examples">
            <span>试试：</span>
            {EXAMPLES.map((example) => (
              <button
                type="button"
                key={example}
                className="example-chip"
                onClick={() => setQuery(example)}
              >
                {example}
              </button>
            ))}
          </div>
        </div>

        <div className="lab-controls">
          <div className="lab-control-block">
            <div className="lab-control-head">
              <span>标签范围</span>
              <button
                type="button"
                className="text-button"
                onClick={() => setTagPanelOpen((open) => !open)}
              >
                {tagPanelOpen ? "收起" : "选择"}
              </button>
            </div>
            {tagIds.length ? (
              <div className="lab-selected-tags">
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
            ) : (
              <span className="field-hint">不限标签，检索整个知识库</span>
            )}
          </div>
          <div className="lab-control-block">
            <div className="lab-control-head">
              <span>QA 拦截层</span>
              <button
                type="button"
                className={`switch ${includeQa ? "is-on" : ""}`}
                role="switch"
                aria-checked={includeQa}
                aria-label="是否测试 QA 层"
                onClick={() => setIncludeQa((value) => !value)}
              >
                <span />
              </button>
            </div>
            <span className="field-hint">
              {includeQa
                ? `同时执行精确查找与 BM25，阈值 ${(qaThreshold * 100).toFixed(0)}%`
                : "跳过 QA 层，直接观察 RAG 检索"}
            </span>
          </div>
        </div>

        {tagPanelOpen ? (
          <div className="lab-tag-panel">
            <TagSelector
              tags={tags}
              selected={tagIds}
              onChange={setTagIds}
              emptyHint="当前知识库还没有标签。"
            />
          </div>
        ) : null}
      </section>

      {running ? <LoadingBlock text="正在执行分层检索…" /> : null}
      {error ? <ErrorBlock message={error} onRetry={run} /> : null}

      {!inspection && !running && !error ? (
        <section className="lab-idle">
          <div className="lab-idle-copy">
            <p className="eyebrow">How it works</p>
            <h2>一次查询，四层证据</h2>
            <p>
              检索实验室按照线上真实链路执行，并返回每个阶段的中间结果。你可以用它校准
              问答阈值、标签划分和精排阈值，而不必猜测“为什么没有召回”。
            </p>
          </div>
          <div className="lab-idle-steps">
            <div className="lab-idle-step">
              <span>01</span>
              <strong>QA 拦截</strong>
              <p>Redis 精确查找 → jieba BM25 → softmax 置信闸门。</p>
            </div>
            <div className="lab-idle-step">
              <span>02</span>
              <strong>查询规划</strong>
              <p>原始问题、假设性问题、子查询三路并发，标签作为前置过滤。</p>
            </div>
            <div className="lab-idle-step">
              <span>03</span>
              <strong>混合召回</strong>
              <p>BGE-M3 稠密与稀疏向量在 Milvus 中混合检索，RRF k=60 粗排。</p>
            </div>
            <div className="lab-idle-step">
              <span>04</span>
              <strong>父块精排</strong>
              <p>子块归并父块后由 reranker 打分，超过阈值才进入提示词。</p>
            </div>
          </div>
        </section>
      ) : null}

      {inspection ? (
        <div className="lab-results">
          <section className="panel lab-summary">
            <div className="lab-summary-query">
              <span className="eyebrow">Inspection result</span>
              <h2>“{inspection.query}”</h2>
              <div className="lab-summary-meta">
                <span>
                  <Icon name="clock" size={14} /> {formatDuration(inspection.elapsed_ms)}
                </span>
                <span>
                  <Icon name="layers" size={14} /> {variants.length} 个查询变体
                </span>
                <span>
                  <Icon name="file" size={14} /> {sources.length} 个父块入模
                </span>
                <span>
                  <Icon name="filter" size={14} />
                  {inspection.tag_ids.length
                    ? `${inspection.tag_ids.length} 个标签收窄`
                    : "全库检索"}
                </span>
              </div>
            </div>
            <div className="lab-summary-badges">
              {includeQa ? (
                qa ? (
                  <div className={`lab-summary-badge ${qaHit ? "is-hit" : "is-miss"}`}>
                    <span>QA 层</span>
                    <RouteBadge route={qa.route} />
                    <strong>{(qa.confidence * 100).toFixed(1)}%</strong>
                  </div>
                ) : (
                  <span className="field-hint">QA 检查未执行</span>
                )
              ) : (
                <div className="lab-summary-badge">
                  <span>QA 层</span>
                  <strong>已跳过</strong>
                </div>
              )}
              <div className="lab-summary-badge">
                <span>精排</span>
                <strong>
                  {retrieval?.rerank_applied ? "BGE reranker" : "未启用"}
                </strong>
              </div>
              <div className="lab-summary-badge">
                <span>阈值</span>
                <strong>{score(trace?.rerank_threshold, 2)}</strong>
              </div>
            </div>
          </section>

          <div className="lab-grid">
            <section className="panel lab-qa-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Layer 01</p>
                  <h2>QA 拦截层</h2>
                </div>
                {qa ? <RouteBadge route={qa.route} /> : <span className="subtle-badge">未测试</span>}
              </div>

              {!includeQa ? (
                <p className="lab-note">本次实验跳过了 QA 层，直接执行 RAG 检索。</p>
              ) : qa ? (
                <>
                  <div className="qa-confidence-block">
                    <div className="qa-confidence-head">
                      <span>最高 softmax 置信度</span>
                      <strong>{(qa.confidence * 100).toFixed(2)}%</strong>
                    </div>
                    <div className="qa-confidence-track">
                      <span
                        className={qaHit ? "is-hit" : ""}
                        style={{ width: `${Math.min(100, qa.confidence * 100)}%` }}
                      />
                      <i style={{ left: `${qaThreshold * 100}%` }} title={`阈值 ${qaThreshold}`} />
                    </div>
                    <span className="field-hint">
                      阈值 {(qaThreshold * 100).toFixed(0)}%，当前
                      {qaHit ? "已达到，线上会直接返回答案。" : "未达到，线上会进入 RAG。"}
                    </span>
                  </div>
                  {qa.matched_question ? (
                    <div className="lab-qa-match">
                      <span>命中问题</span>
                      <strong>{qa.matched_question}</strong>
                    </div>
                  ) : null}
                  {qa.answer ? (
                    <div className="lab-qa-answer">
                      <span>标准答案</span>
                      <p>{qa.answer}</p>
                    </div>
                  ) : null}
                  {qa.candidates?.length ? (
                    <div className="lab-qa-candidates">
                      <div className="section-label">候选问题</div>
                      {qa.candidates.slice(0, 5).map((candidate) => (
                        <div className="lab-qa-candidate" key={candidate.id}>
                          <span>{truncate(candidate.question, 72)}</span>
                          <strong>{(candidate.softmax * 100).toFixed(1)}%</strong>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null}
            </section>

            <section className="panel lab-funnel-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Layer 02–04</p>
                  <h2>召回与精排漏斗</h2>
                </div>
                <span className="subtle-badge">RRF k={rrfK}</span>
              </div>
              <div className="lab-funnel">
                <FunnelRow label="查询变体" value={variants.length} max={variants.length} tone="sand" />
                <FunnelRow
                  label="向量命中"
                  value={trace?.vector_hits ?? 0}
                  max={trace?.vector_hits ?? 1}
                  tone="blue"
                />
                <FunnelRow
                  label="融合父块"
                  value={trace?.fused_parent_count ?? 0}
                  max={trace?.vector_hits ?? 1}
                  tone="green"
                />
                <FunnelRow
                  label="精排通过"
                  value={trace?.accepted ?? sources.length}
                  max={trace?.fused_parent_count ?? 1}
                  tone="orange"
                />
              </div>
              <div className="lab-funnel-foot">
                <span>
                  标签过滤：
                  {trace?.tag_filter?.document_count === null ||
                  trace?.tag_filter?.document_count === undefined
                    ? "未启用"
                    : `${trace.tag_filter.document_count} 篇文档`}
                </span>
                <span>
                  {trace?.rerank_enabled === false
                    ? "Reranker 已关闭（配置）"
                    : trace?.rerank_applied
                      ? "Reranker 已生效"
                      : "未执行精排"}
                </span>
              </div>
              {trace?.fallback_reason ? (
                <div className="inline-warning">
                  <Icon name="alert" size={15} /> {trace.fallback_reason}
                </div>
              ) : null}
            </section>
          </div>

          {retrieval?.queries.length ? (
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Query planning</p>
                  <h2>三路查询变体</h2>
                </div>
                <span className="panel-total">{retrieval.queries.length}</span>
              </div>
              <div className="variant-grid">
                {retrieval.queries.map((variant, index) => (
                  <VariantCard variant={variant} index={index} key={`${variant.kind}-${index}`} />
                ))}
              </div>
            </section>
          ) : null}

          {inspection.retrieval_error ? (
            <ErrorBlock message={inspection.retrieval_error} />
          ) : null}

          {sources.length ? (
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Accepted parents</p>
                  <h2>进入提示词的父块</h2>
                </div>
                <span className="subtle-badge">
                  {sources.length} 个 · 按分数降序
                </span>
              </div>
              <div className="lab-sources">
                {sources.map((source, index) => (
                  <SourceCard source={source} index={index} key={source.parent_id} />
                ))}
              </div>
            </section>
          ) : null}

          <section className="panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Candidate ranking</p>
                <h2>父块候选与精排结果</h2>
              </div>
              <label className="inline-checkbox">
                <input
                  type="checkbox"
                  checked={onlyAccepted}
                  onChange={(event) => setOnlyAccepted(event.target.checked)}
                />
                只看通过
              </label>
            </div>

            {candidates.length ? (
              <>
                <div className="candidate-list">
                  <div className="candidate-list-head">
                    <span>#</span>
                    <span>父块</span>
                    <span>融合分</span>
                    <span>最佳变体</span>
                    <span>精排分</span>
                    <span>状态</span>
                  </div>
                  {visibleCandidates.map((candidate) => (
                    <CandidateRow candidate={candidate} key={candidate.parent_id} />
                  ))}
                </div>
                {candidates.length > 12 ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm candidate-more"
                    onClick={() => setShowAllCandidates((value) => !value)}
                  >
                    {showAllCandidates
                      ? "收起候选"
                      : `展开全部 ${candidates.length} 个候选`}
                  </button>
                ) : null}
              </>
            ) : (
              <div className="mini-empty">
                <Icon name="layers" size={24} />
                <p>本次检索没有产生父块候选，可能没有命中任何向量或标签过滤过严。</p>
              </div>
            )}
          </section>

          <section className="panel lab-diagnostics">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Diagnostics</p>
                <h2>链路诊断数据</h2>
              </div>
              <span className="subtle-badge">只读</span>
            </div>
            <div className="diagnostics-grid">
              <div>
                <span className="section-label">Planner</span>
                <pre>{JSON.stringify(trace?.planner ?? {}, null, 2)}</pre>
              </div>
              <div>
                <span className="section-label">Timings</span>
                <pre>{JSON.stringify(trace?.timings ?? {}, null, 2)}</pre>
              </div>
              <div>
                <span className="section-label">Weights</span>
                <pre>{JSON.stringify(trace?.weights ?? {}, null, 2)}</pre>
              </div>
              <div>
                <span className="section-label">QA diagnostics</span>
                <pre>{JSON.stringify(qa?.diagnostics ?? {}, null, 2)}</pre>
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function FunnelRow({
  label,
  value,
  max,
  tone,
}: {
  label: string;
  value: number;
  max: number;
  tone: "sand" | "blue" | "green" | "orange";
}) {
  const ratio = max > 0 ? Math.min(100, Math.max(value ? 4 : 0, (value / max) * 100)) : 0;
  return (
    <div className="funnel-row">
      <span className="funnel-label">{label}</span>
      <div className="funnel-track">
        <span className={`funnel-fill tone-${tone}`} style={{ width: `${ratio}%` }} />
      </div>
      <strong>{formatNumber(value)}</strong>
    </div>
  );
}

function VariantCard({ variant, index }: { variant: QueryVariant; index: number }) {
  return (
    <div className={`variant-card variant-${variant.kind}`}>
      <div className="variant-card-head">
        <span className="variant-index">{String(index + 1).padStart(2, "0")}</span>
        <span className="variant-kind">
          {VARIANT_LABELS[variant.kind] ?? variant.kind}
        </span>
        <span className="variant-weight">权重 {score(variant.weight, 2)}</span>
      </div>
      <p>{variant.text}</p>
      <span className="variant-label">{variant.label}</span>
    </div>
  );
}

function SourceCard({ source, index }: { source: RetrievalSource; index: number }) {
  return (
    <details className="lab-source-card" open={index === 0}>
      <summary>
        <span className="source-rank">{String(index + 1).padStart(2, "0")}</span>
        <span className="source-main">
          <strong>{source.document_title}</strong>
          <small>{source.heading_path || "根章节"}</small>
        </span>
        <span className="source-scores">
          <span className="score-chip score-primary">score {score(source.score)}</span>
          {source.rrf_score !== undefined ? (
            <span className="score-chip">RRF {score(source.rrf_score, 4)}</span>
          ) : null}
          {source.query_variant ? (
            <span className="score-chip score-variant">{source.query_variant}</span>
          ) : null}
        </span>
        <Icon name="chevron-down" size={15} className="source-chevron" />
      </summary>
      <div className="lab-source-content">{source.content}</div>
    </details>
  );
}

function CandidateRow({ candidate }: { candidate: RetrievalCandidate }) {
  return (
    <div className={`candidate-row ${candidate.accepted ? "is-accepted" : ""}`}>
      <span className="candidate-rank">{String(candidate.rank).padStart(2, "0")}</span>
      <div className="candidate-main">
        <strong>{candidate.document_title}</strong>
        <small>{candidate.heading_path || "根章节"}</small>
        <p>{truncate(candidate.preview, 130)}</p>
      </div>
      <span className="candidate-score">{score(candidate.rrf_score, 4)}</span>
      <span className="candidate-variant">{candidate.best_variant}</span>
      <span className={`candidate-score ${candidate.accepted ? "is-pass" : ""}`}>
        {score(candidate.rerank_score)}
      </span>
      <span className={`candidate-state ${candidate.accepted ? "is-pass" : ""}`}>
        {candidate.accepted ? "通过" : "未通过"}
      </span>
    </div>
  );
}
