# 雨涛知识库 · 标签化知识库系统

一个可在本地 Docker 完整运行的 RAG 知识库系统：文档解析与父子块索引、BGE-M3 稠密 + 稀疏混合检索、Redis/BM25 高频问答层、标签过滤、流式对话与引用溯源，以及可视化检索实验室。

> 前端地址：<http://127.0.0.1:8000> · API 文档：<http://127.0.0.1:8000/api/docs>

---

## 目录

- [功能概览](#功能概览)
- [系统架构](#系统架构)
- [技术栈](#技术栈)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [端口与默认凭据](#端口与默认凭据)
- [使用流程](#使用流程)
- [演示文档](#演示文档)
- [检索链路细节](#检索链路细节)
- [配置说明](#配置说明)
- [MinerU 可选解析服务](#mineru-可选解析服务)
- [本地开发与测试](#本地开发与测试)
- [冒烟测试](#冒烟测试)
- [常见问题](#常见问题)
- [已知限制](#已知限制)

---

## 功能概览

| 模块 | 能力 |
| --- | --- |
| 知识库 | 多知识库隔离；文档、标签、问答对、向量都按 KB 边界隔离 |
| 文档 | PDF / Markdown / TXT 上传；SHA-256 去重；后台异步解析；进度与阶段展示；重新解析；原文下载 |
| 解析 | 可选 MinerU OCR 解析；不可用时自动降级 PyMuPDF；Markdown 与图片存入 MinIO，保证可溯源 |
| 切片 | Markdown 标题切分 + 中文递归切分；父块用于上下文与精排，子块用于向量召回 |
| 标签 | 知识库内标签；文档与问答对均可打标；筛选使用 **ANY（并集）** 语义 |
| QA 高频层 | Redis 精确归一化匹配；未命中时 jieba + BM25 + softmax 高置信判定；命中回写 Redis |
| RAG | 原始问题 / 假设性问题 / 子查询三路并发召回；Milvus 稠密+稀疏混合检索；父块级加权 RRF；BGE reranker 阈值过滤 |
| 对话 | SSE 流式输出；展示路由、置信度、引用、完整检索 trace；历史会话；标签过滤 |
| 检索实验室 | 并排查看 QA 层判定、查询变体、RRF 候选、rerank 分数与淘汰原因 |
| 运维 | 仪表盘统计、系统健康检查、模型预热、可选 Attu / Adminer |
| 降级 | 未配置 LLM 时使用抽取式回答，不影响检索、引用和标注流程 |

---

## 演示文档

[`sample_docs/`](sample_docs/) 提供 10 份可直接上传的 Markdown 演示资料，覆盖产品说明、知识库建设、检索机制、部署运维、数据安全、客户服务、计费退款、FAQ、入职规范和术语指标。建议先阅读 [`sample_docs/README.md`](sample_docs/README.md)，按其中的标签建议和验收问题建立演示知识库。

除与项目直接相关的技术参数外，演示资料中的公司、价格、联系方式和 SLA 均为虚构内容，正式使用前请替换为真实业务文档。

---

## 系统架构

```text
                          ┌──────────────────────────── 离线建库 ────────────────────────────┐
上传 PDF/MD/TXT ──► MinIO(raw) ──► Parser(MinerU 可选 / PyMuPDF 兜底) ──► Markdown + 图片(MinIO)
                                                                                 │
                                                                    标题切分 + 中文递归切分
                                                                      （父块 + 子块，带标题路径）
                                                                                 │
                                                                     BGE-M3 dense + sparse
                                                                                 ▼
                                                                          Milvus 2.5
                          └───────────────────────────────────────────────────────────────────┘

                          ┌──────────────────────────── 在线问答 ────────────────────────────┐
Query ──► Redis 精确匹配（归一化问题）──命中──► 返回 MySQL 答案
   │
   └─未命中─► jieba 分词 + BM25 评分 + softmax ──≥ 0.9 且满足守卫条件──► 返回答案 + Redis 回写
                    │
                    └─未命中─► 查询规划：原始问题 / 假设性问题 / 子查询（LLM 可选）
                                      │
                                      ▼
                        BGE-M3 并发生成 dense + sparse
                                      │
                                      ▼
                   Milvus 每路混合检索（内部 RRFRanker k=60）
                                      │
                                      ▼
             子块命中 → 父块去重 → 变体内去重 → 加权外层 RRF(k=60)
                                      │
                                      ▼
                              Top-30 父块（MySQL 补全）
                                      │
                                      ▼
                        BGE reranker(query, parent) ≥ 0.62
                                      │
                                      ▼
                      Top-8 父块 → 提示词 + 引用 → LLM 流式回答
                          └───────────────────────────────────────────────────────────────────┘
```

### 关键实现说明

1. **离线与在线解耦**：上传接口只负责存储与入队，解析、切分、向量化由 `arq` worker 在后台执行；前端轮询文档状态。
2. **父子块**：子块（默认约 420 字）写入 Milvus 用于精确召回；命中后按 `parent_id` 聚合为父块（默认约 1600 字），再做 rerank 与上下文拼装，避免上下文被切碎。
3. **RRF 两层融合**：Milvus 内部用 `RRFRanker(k=60)` 融合 dense/sparse；多查询变体之间在父块级再做一次加权 RRF。同一变体内同一父块只计一次，防止长章节因命中多个子块而刷分。
4. **标签过滤**：查询先按标签求出允许的 `doc_id` 集合，再作为 Milvus 标量过滤条件；同时作用于 QA 层。多标签是 **ANY**（任一命中）语义。
5. **QA 软归一化口径**：只对 **BM25 > 0** 的候选做 softmax，而不是把全库零分问题都计入分母。否则问答对越多，0.9 越不可达。仍保留 `min_score`、`min_overlap` 和 `0.9` 三重门槛，属于保守的高置信命中。
6. **可观测性**：每轮对话保存完整 trace（变体、耗时、融合候选、rerank 分数、淘汰原因），检索实验室可直接复现。

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | React 19、TypeScript、Vite 6、React Router 7（HashRouter）、react-markdown、自研 CSS 设计系统 |
| API | FastAPI、SQLAlchemy 2 async、asyncmy、Pydantic v2 |
| 任务 | arq + Redis |
| 关系库 | MySQL 8.4 |
| 缓存/队列 | Redis 7.4 |
| 对象存储 | MinIO |
| 向量库 | Milvus 2.5 standalone + etcd |
| 模型服务 | FlagEmbedding、BGE-M3、bge-reranker-v2-m3、PyTorch CPU |
| 解析 | MinerU 4.2（可选，`mineru-kit` CPU flash tier）、PyMuPDF / pymupdf4llm 兜底 |
| 流式 | SSE（`text/event-stream`） |

---

## 目录结构

```text
.
├── backend/
│   ├── app/
│   │   ├── api/            # KB / 标签 / 文档 / QA / 对话 / 检索 / 统计 / 系统
│   │   ├── clients/        # Milvus、模型服务、MinIO、解析器、LLM
│   │   ├── core/           # 切片、BM25、RRF、提示词、文本处理
│   │   ├── services/       # 建库流水线、QA 层、RAG 检索、对话流
│   │   ├── config.py       # 全部环境变量配置
│   │   ├── models.py       # SQLAlchemy 数据模型
│   │   ├── main.py         # FastAPI 入口与静态前端托管
│   │   └── worker.py       # arq worker
│   ├── tests/              # 纯逻辑单元测试（无需外部服务）
│   ├── Dockerfile
│   ├── requirements.txt
│   └── requirements-dev.txt
├── frontend/               # React 单页应用（构建后由 backend 托管）
├── model_service/          # BGE-M3 + reranker HTTP 服务
├── mineru_service/         # MinerU CPU 包装服务（compose profile: mineru）
├── scripts/smoke_test.py   # 端到端冒烟测试
├── docker-compose.yml
└── .env.example
```

---

## 快速开始

### 1. 环境要求

- Docker Desktop（含 Compose v2）或 Linux Docker + Compose。
- **内存建议 ≥ 10 GB**：Milvus、MySQL、Redis 之外，BGE-M3 与 reranker 在 CPU 上会同时常驻内存。
- **磁盘建议 ≥ 15 GB**：镜像、Milvus 数据、两个模型权重与 HF 缓存。
- Windows 建议在 Docker Desktop → Settings → Resources 中分配至少 8–10 GB 内存。

### 2. 准备配置

```bash
cp .env.example .env
```

至少修改 `.env` 中的 MySQL / MinIO 默认密码。端口与可选功能按需调整。

国内网络构建慢时，可在 `.env` 中取消注释：

```dotenv
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
NPM_REGISTRY=https://registry.npmmirror.com
DEBIAN_MIRROR=https://mirrors.tuna.tsinghua.edu.cn
HF_ENDPOINT=https://hf-mirror.com
```

`DEBIAN_MIRROR` 只替换 `deb.debian.org` 主机名，保留 Debian 的 `/debian` 与 `/debian-security` 路径；留空则使用官方源。

### 3. 启动

```bash
docker compose up -d --build
```

首次启动会：

1. 拉取 MySQL / Redis / MinIO / etcd / Milvus 镜像；
2. 构建应用镜像与模型镜像（PyTorch CPU 依赖较大）；
3. 模型服务首次启动时从 HuggingFace 下载 BGE-M3 与 reranker（数 GB，耗时取决于网络）；
4. 应用在依赖健康后启动，前端由 FastAPI 直接托管。

查看进度：

```bash
docker compose ps
docker compose logs -f models
docker compose logs -f app worker
```

模型就绪后，在页面「系统设置」点击 **预热模型**，或执行：

```bash
curl -X POST http://127.0.0.1:8000/api/v1/system/warmup
```

打开 <http://127.0.0.1:8000>。

### 4. 可选组件

```bash
# MinerU 解析（扫描件 / 复杂版面推荐）
docker compose --profile mineru up -d --build mineru

# Milvus 可视化 Attu + MySQL Adminer
docker compose --profile tools up -d
```

Attu：<http://127.0.0.1:3000> · Adminer：<http://127.0.0.1:8080>。

---

## 端口与默认凭据

所有端口默认只绑定 `127.0.0.1`，不对外网开放。

| 服务 | 端口 | 默认账号 / 密码（`.env` 可改） |
| --- | --- | --- |
| Web + API | `8000` | 无登录（本地单用户） |
| MySQL | `3306` | `tagrag` / `tagrag_change_me`；root 见 `.env` |
| Redis | `6379` | 无密码 |
| MinIO API / 控制台 | `9000` / `9001` | `tagragminio` / `tagragminio_change_me` |
| Milvus | `19530` / 健康 `9091` | 无鉴权 |
| 模型服务 | `8002` → 容器 `8000` | 无鉴权 |
| MinerU | `8001` | 无鉴权 |
| Attu | `3000` | Milvus 可视化 |
| Adminer | `8080` | MySQL 可视化 |

> 默认密码仅用于本地演示。请修改后再使用；不要将该栈直接暴露到公网。系统本身没有登录与权限体系。

---

## 使用流程

1. **创建知识库**：按业务域拆分（如「产品手册」「售后政策」「内部制度」）。
2. **创建标签**：标签属于知识库，不能跨库共享。
3. **上传文档**：支持 PDF / MD / TXT，单文件默认上限 50 MB；可同时选择标签。
4. **等待索引**：上传后由 worker 解析 → 切分 → 向量化 → 写入 Milvus；详情页可查看父子块结构与原文。
5. **维护问答对**：手工新增、CSV 导入/导出、启用/停用、标签绑定；可即时测试命中路由。
6. **对话**：在问答页选择标签范围后提问；可查看路由、引用、父块与完整 trace。
7. **检索实验室**：输入 query 并开关 QA 层，观察查询变体、RRF 候选、rerank 分数和阈值淘汰。
8. **系统设置**：查看各组件健康状态、运行时参数和模型预热。

CSV 导入表头支持：

```csv
question,answer,tags,enabled
退款需要什么条件？,购买后 7 天内可申请退款。,退款;售后,true
如何开发票？,在订单详情页自助开具。,发票,
```

`question`/`问题`、`answer`/`答案` 为必需列；`tags`/`标签`、`enabled`/`启用` 可选。标签用 `;`、`，`、`|` 等分隔。

---

## 检索链路细节

### 离线建库

- 原文件、解析后的 Markdown、图片资产分别存入 MinIO：`raw/{doc_id}/`、`markdown/{doc_id}.md`、`assets/{doc_id}/`。
- Markdown 按 `#`–`####` 标题切分；相邻小章节会合并到父块预算内，超长章节按段落/句读递归切分。
- 子块写入 Milvus 字段：`id / kb_id / doc_id / parent_id / dense / sparse`。
- dense 索引：HNSW + COSINE；sparse 索引：`SPARSE_INVERTED_INDEX` + IP。
- 重复上传同一 KB 内相同 SHA-256 文件返回 409 并给出已有文档 ID。

### QA 高频层

1. 问题做 NFKC + casefold + 去标点归一化，查 Redis Hash。
2. 未命中则对所有启用的问答对做 jieba 分词与 BM25 打分。
3. **仅对 BM25 > 0 的候选做 softmax**，同时要求：
   - `top_score ≥ QA_MIN_BM25_SCORE`（默认 0.4）
   - `top_softmax ≥ QA_FUZZY_THRESHOLD`（默认 0.9）
   - `token_overlap ≥ QA_MIN_TOKEN_OVERLAP`（默认 0.5）
   - 命中问题需满足当前标签过滤
4. 命中后读取 MySQL 答案，并把「本次 query 归一化形式 → 命中答案」回写 Redis，下一次同样问法直接命中。
5. 标签删除、问答增删改会递增 Redis 版本号并使内存 BM25 索引失效重建。

> 0.9 是保守阈值：有两个分数接近的正向候选时，softmax 会低于 0.9，从而继续走 RAG。这是刻意的「宁可多走 RAG，也不返回错误高频答案」。

### RAG 召回与精排

- 查询变体：原始问题 1.0、假设性问题 0.75、子查询 0.9；最多 6 路（`QUERY_VARIANT_LIMIT`）。
- 变体由 LLM 生成；未配置 LLM 时只用原始问题，不影响系统可用性。
- 每路并发 Milvus 混合检索，候选上限 `MILVUS_CANDIDATE_LIMIT=40`。
- 父块融合：子块 → 父块去重 → 变体内去重 → 加权 RRF → Top-30。
- BGE reranker 对 `query` 与父块内容精排，`RERANK_THRESHOLD=0.62`；仅通过的父块进入提示词，最多 `RERANK_TOP_N=8`。
- reranker 不可用时降级为按 RRF 取前 8 个父块，并在 trace 中标记 `fallback_reason`。
- 拼装上下文有硬字符预算 `CONTEXT_MAX_CHARS=14000`，引用只包含实际进入提示词的内容。

### SSE 事件

`POST /api/v1/chat/stream` 返回 `text/event-stream`，事件类型：

| type | 内容 |
| --- | --- |
| `meta` | `session_id`、用户消息 ID、会话标题 |
| `route` | `exact` / `fuzzy_bm25` / `rag`、置信度、QA 诊断 |
| `status` | 当前阶段与细节（检查 QA、规划变体、召回、生成） |
| `sources` | 引用列表（父块、文档标题、章节、分数） |
| `trace` | 完整检索 trace |
| `delta` | 增量回答文本 |
| `done` | 消息 ID、最终引用、trace、时间 |
| `error` | 错误文本（流内错误） |

---

## 配置说明

所有变量均可在 `.env` 中覆盖，应用与 worker 通过 `env_file: .env` 读取；Compose 同时用这些变量做端口、构建参数替换。

### 常用项

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_PORT` | `8000` | Web 端口（仅绑定 127.0.0.1） |
| `MAX_UPLOAD_MB` | `50` | 上传大小上限 |
| `PARSER_MODE` | `auto` | `auto` / `mineru` / `pymupdf` |
| `MINERU_TIER` | `flash` | MinerU 解析档位（CPU 建议 flash） |
| `PIP_INDEX_URL` | PyPI | 构建时 pip 源（写入 `.env` 生效） |
| `NPM_REGISTRY` | npmjs | 构建时 npm 源 |
| `DEBIAN_MIRROR` | 空（官方源） | 构建时替换 `deb.debian.org` 主机名，例如清华镜像 |
| `HF_ENDPOINT` | huggingface.co | 模型下载源，国内可设 `https://hf-mirror.com` |
| `HF_HUB_DISABLE_XET` | `1` | 禁用 Xet 传输；部分镜像不支持 Xet，会导致下载卡住 |
| `PRELOAD_MODELS` | `true` | 模型服务启动后后台加载模型 |
| `MODEL_DEVICE` | `cpu` | `cpu` / `cuda` / `mps` |
| `MODEL_USE_FP16` | `false` | GPU 上建议 `true` |
| `MODEL_BATCH_SIZE` | `8` | 模型服务推理 batch |
| `MODEL_CONCURRENCY` | `1` | 模型服务并发推理上限 |
| `RERANK_ENABLED` | `true` | 关闭后直接使用 RRF Top-8，节省内存 |
| `RERANK_THRESHOLD` | `0.62` | rerank 接纳阈值 |
| `QA_FUZZY_THRESHOLD` | `0.9` | QA softmax 高置信阈值 |
| `QA_MIN_TOKEN_OVERLAP` | `0.5` | QA query token 覆盖率下限 |
| `QA_MIN_BM25_SCORE` | `0.4` | QA BM25 分数下限 |
| `RRF_K` | `60` | Milvus 内部与父块外层 RRF 的 k |
| `PARENT_TOP_K` | `30` | 融合后进入 rerank 的父块数 |
| `RERANK_TOP_N` | `8` | 最终进入提示词的父块数 |
| `QUERY_REWRITE_ENABLED` | `true` | 是否调用 LLM 生成假设问题/子查询 |
| `CONTEXT_MAX_CHARS` | `14000` | 上下文硬预算 |
| `CHAT_HISTORY_MESSAGES` | `8` | 参与提示词的历史消息数 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 空 | OpenAI 兼容接口；留空使用抽取式回答 |

### LLM 示例

DeepSeek：

```dotenv
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-xxxxxxxxxxxxxxxx
LLM_MODEL=deepseek-chat
```

本地 Ollama（Windows / macOS 的 Docker Desktop 可直接访问 `host.docker.internal`）：

```dotenv
LLM_BASE_URL=http://host.docker.internal:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=qwen2.5:7b
```

修改后重启应用：

```bash
docker compose up -d app worker
```

未配置 LLM 时，系统会返回带引用的「抽取式整理」答案，并在回答开头注明未配置 LLM。

### GPU（可选，未默认启用）

当前镜像安装的是 **CPU 版 PyTorch**。如需 GPU：

1. 安装 NVIDIA Container Toolkit，并确认 `docker run --gpus all nvidia/cuda:12.4.0-base-ubuntu22.04 nvidia-smi` 可用；
2. 把 `model_service/Dockerfile` 中 torch 安装改为对应 CUDA 版本（例如 `--index-url https://download.pytorch.org/whl/cu124`），基础镜像与驱动需匹配；
3. 在 Compose 的 `models` 服务增加 `gpus: all`（或 `deploy.resources.reservations.devices`）；
4. 设置 `MODEL_DEVICE=cuda`、`MODEL_USE_FP16=true`，重新构建 `docker compose build models`。

CPU 下首次索引与 rerank 会明显慢于 GPU，属预期行为。

---

## MinerU 可选解析服务

- 默认 `PARSER_MODE=auto`：健康检查通过则走 MinerU，否则自动降级 PyMuPDF，并缓存 60 秒失败状态，避免每个文档都探测。
- 强制 MinerU：`PARSER_MODE=mineru`，MinerU 不可用时文档会失败，而不是降级。
- 强制本地兜底：`PARSER_MODE=pymupdf`，完全不探测 MinerU。
- MinerU 服务使用 `mineru>=4.2,<4.3` 的 `mineru-kit parse --tier flash --ocr-mode auto`，输出 Markdown、图片与 JSON，由后端打包成 ZIP 读取。
- 首次解析会下载所选档位模型（数百 MB 到数 GB）。启动日志：

```bash
docker compose logs -f mineru
```

- 若 MinerU 输出超过限制或解析超时，可调整 `MINERU_TIMEOUT`、`MINERU_MAX_UPLOAD_MB`、`MINERU_MAX_OUTPUT_MB`。
- 扫描件在未启动 MinerU 时使用 PyMuPDF 可能只得到极少文本；系统会给出「疑似扫描件」错误提示。

---

## 本地开发与测试

### 前端开发模式

```bash
cd frontend
npm install
npm run dev     # http://localhost:5173，/api 代理到 127.0.0.1:8000
```

生产构建：

```bash
npm run build   # tsc --noEmit && vite build
```

构建产物在 `frontend/dist`，Docker 镜像会自动构建并复制到 `/app/static`。

### 后端本地运行

后端依赖 Python 3.11。可只用 Docker 跑基础设施，在宿主机运行应用：

```bash
docker compose up -d mysql redis minio etcd milvus models
cd backend
python -m venv .venv
source .venv/Scripts/activate        # Windows Git Bash
pip install -r requirements.txt

export DATABASE_URL='mysql+asyncmy://tagrag:tagrag_change_me@127.0.0.1:3306/tagrag?charset=utf8mb4'
export REDIS_URL='redis://127.0.0.1:6379/0'
export MILVUS_URI='http://127.0.0.1:19530'
export MINIO_ENDPOINT='127.0.0.1:9000'
export MINIO_ACCESS_KEY='tagragminio'
export MINIO_SECRET_KEY='tagragminio_change_me'
export MODEL_SERVICE_URL='http://127.0.0.1:8002'
uvicorn app.main:app --reload --port 8000
# 另开终端：
arq app.worker.WorkerSettings
```

Windows PowerShell 使用 `$env:DATABASE_URL="..."` 形式。

### 单元测试与 Lint

```bash
cd backend
pip install -r requirements-dev.txt
pytest
ruff check app tests
```

测试只覆盖纯逻辑（BM25、softmax、QA 选择、RRF、上下文预算、Markdown 切片、文本处理），不依赖 MySQL / Milvus / 模型服务。当前 30 个用例。

### 前端类型检查

```bash
cd frontend
npm run typecheck
```

---

## 冒烟测试

启动完整栈并完成模型预热后，在项目根目录执行：

```bash
python scripts/smoke_test.py
```

脚本会：

1. 等待模型服务就绪（默认最多 600 秒）；
2. 创建临时 KB 与标签；
3. 上传一段示例 Markdown 并等待索引完成；
4. 新建问答对并验证 QA 层命中；
5. 调用检索实验室，确认 RAG 返回父块；
6. 走一次完整 SSE 对话；
7. 默认清理临时 KB，`--keep` 可保留现场。

常用参数：

```bash
python scripts/smoke_test.py --base-url http://127.0.0.1:8000 --wait 900
python scripts/smoke_test.py --keep
```

---

## 常见问题

### 模型服务一直 `loading`

首次启动需要下载 BGE-M3 与 reranker（合计数 GB）。查看：

```bash
docker compose logs -f models
docker compose exec models du -sh /models/huggingface
```

国内网络设置 `HF_ENDPOINT=https://hf-mirror.com` 后重建/重启模型服务。模型会缓存在 `model_cache` 卷中，不会重复下载。下载完成前不要反复重启容器。若下载卡在某个 `.incomplete` 文件长时间不动，确认 `HF_HUB_DISABLE_XET=1`（默认已开启）；部分镜像不支持 Xet 传输。

模型服务只预取 BGE-M3 的 config、tokenizer 与 PyTorch 权重，不会下载仓库里的 ONNX 导出和演示图片，首次下载量约 2.3 GB 而不是 4.5 GB。

### 构建时报 `proxyconnect tcp ... 127.0.0.1:7897 refused`

Docker Desktop 设置了手动 HTTP/HTTPS 代理（例如 Clash 的 7897），但代理软件未启动。启动代理软件，或到 Docker Desktop → Settings → Resources → Proxies 关闭手动代理/改为系统代理后重试。这是本机 Docker 配置问题，不是项目配置。

### 配置 LLM 后提问提示“处理失败”

先看应用日志：

```bash
docker compose logs --tail=120 app
```

如果出现 `httpx.ConnectError` / `httpcore.ConnectError`，说明应用容器无法访问 `LLM_BASE_URL`，不是 API Key 或模型名的问题。常见原因是 Docker Desktop 的手动代理仍指向 `http://127.0.0.1:7897`，但代理软件已经关闭；Docker 会把容器的 80/443 流量交给这个代理，表现为 HTTP 500 或 TLS `unexpected eof`。

从容器内验证：

```bash
docker compose exec app curl -sS -o /dev/null -w '%{http_code}\n' \
  https://api.deepseek.com/v1/models
```

返回 401 或 200 说明网络可达（未带 Key 时 401 正常）；连接失败或 TLS EOF 则检查 Docker 代理。修复方式：

1. 启动配置中实际监听 7897 的代理软件；或
2. 打开 Docker Desktop → Settings → Resources → Proxies，关闭 Manual proxy（选择 System proxy / No proxy），Apply & restart；
3. 重启应用：`docker compose up -d --force-recreate app worker`；
4. 在「运行状态」确认 LLM 为 `ok`，再重新提问。

流式问答在 LLM 网络异常时可能只显示“处理失败：”，因为底层 `httpx.ConnectError` 的文本为空；完整原因以应用日志和「运行状态」中的 LLM 详情为准。

### 构建很慢或 pip/npm 超时

在 `.env` 中设置：

```dotenv
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
NPM_REGISTRY=https://registry.npmmirror.com
DEBIAN_MIRROR=https://mirrors.tuna.tsinghua.edu.cn
```

然后 `docker compose build --no-cache app`。模型服务与 MinerU 同理，构建参数会从 `.env` 读取。

### `MinerU unavailable` / PDF 解析失败

- 默认 `auto` 会降级 PyMuPDF；扫描件会给出明确提示。
- 启动 MinerU：`docker compose --profile mineru up -d --build mineru`。
- 仍失败时检查 `docker compose logs mineru`，确认模型下载完成、上传大小未超限。

### QA 层总是不命中

0.9 的 softmax 是保守阈值，且只对正向 BM25 候选归一化。可依次调整：

```dotenv
QA_FUZZY_THRESHOLD=0.85
QA_MIN_TOKEN_OVERLAP=0.4
QA_MIN_BM25_SCORE=0.3
```

修改后重启 app/worker。检索实验室会显示 `top_score`、`top_softmax`、`token_overlap`，可据此判断是分数不足还是标签过滤导致。

### 检索有候选，但最终没有引用

说明所有父块都低于 `RERANK_THRESHOLD=0.62`。检索实验室的 `candidates` 会显示每个父块的 `rerank_score` 和 `accepted`。可将阈值下调到 `0.5` 观察效果，或上传更聚焦的资料。

### Milvus 启动失败 / 健康检查不过

- 首次启动给 Milvus 60–120 秒；
- 查看 `docker compose logs milvus etcd minio`；
- Linux 某些环境需要 `vm.max_map_count=262144`；
- Docker Desktop 内存不足会反复重启容器，先把内存调到 8 GB 以上。

### 端口被占用

在 `.env` 修改 `APP_PORT`、`MYSQL_PORT`、`MINIO_PORT` 等；容器内部通信不受影响。

### 如何彻底重置

```bash
docker compose --profile mineru --profile tools down -v
```

会删除 MySQL、MinIO、Milvus、Redis、模型缓存与 MinerU 缓存，不可恢复。

### 是否支持多用户 / 登录 / 权限？

不支持。这是一个本地单用户系统，没有认证、租户和操作审计；不要直接暴露到公网。若要多人使用，应在前面加反向代理与统一认证，并做租户级过滤。

---

## 已知限制

- **无数据库迁移工具**：使用 SQLAlchemy `create_all` 建表。升级包含字段/约束变化的版本时，需要自行迁移或重建数据库卷。
- **单一 Milvus collection**：所有知识库共用一张 collection，用 `kb_id` 标量字段隔离；规模增大后可考虑分 collection。
- **QA 缓存版本依赖 Redis**：Redis 不可用时仍可走进程内索引，但多副本之间的失效同步会退化；当前默认单 app 副本。
- **CPU 推理延迟**：BGE-M3 + reranker 在 CPU 上首次请求和批量索引较慢；实际部署建议 GPU。
- **扫描件依赖 MinerU**：PyMuPDF 兜底不提供 OCR。
- **单用户无鉴权**：见上节安全说明。
- **答案质量取决于资料和 LLM**：系统提供引用与 trace，便于人工核验；未配置 LLM 时是抽取式整理，不做生成。

---

如果这个项目对你有帮助，可以按自己的业务域先创建一个知识库、上传 2–3 份文档并跑一遍冒烟测试；检索实验室是调参和排查召回问题最快的地方。
