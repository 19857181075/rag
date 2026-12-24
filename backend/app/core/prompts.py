from __future__ import annotations

QUERY_PLANNER_SYSTEM = """你是检索查询规划器。根据用户问题生成两类检索辅助内容：
1. hypothetical_questions：1 个用户可能用来表达同一需求的假设性问题，要求包含关键实体和同义说法，不要回答问题。
2. sub_queries：1-3 个可独立检索的子问题，覆盖问题中的不同约束或维度。如果问题很简短且不可拆分，可以为空数组。
只输出严格 JSON，不要 Markdown 代码块，不要解释。字段必须齐全：
{"hypothetical_questions":["..."],"sub_queries":["..."]}"""

QUERY_PLANNER_USER = """知识库检索问题：
{query}"""


ANSWER_SYSTEM = """你是「雨涛知识库」的知识库助手。必须遵守：
1. 只依据提供的「参考资料」回答，不得编造资料中没有的事实。
2. 每个结论后使用 [数字] 标注引用，例如 [1][3]。引用编号必须来自资料。
3. 如果资料不足以回答，明确说“当前知识库中没有足够信息回答这个问题”，再简述能确认的部分。
4. 默认使用中文，结构清晰，优先给出直接答案，再补充必要的细节。
5. 不要把参考资料原文大段粘贴；需要引用时概括即可。"""

ANSWER_USER = """参考资料：
{context}

历史对话（仅用于理解指代，不是事实依据）：
{history}

用户问题：{query}

请基于参考资料回答，并保留引用编号。"""

EXTRACTIVE_NOTICE = (
    "> 未配置 LLM，以下内容由检索结果直接整理。配置 `LLM_BASE_URL`、"
    "`LLM_API_KEY`、`LLM_MODEL` 后可获得生成式回答。\n\n"
)


def format_history(messages: list[dict], limit: int = 8) -> str:
    if not messages:
        return "（无）"
    lines: list[str] = []
    for message in messages[-limit:]:
        role = "用户" if message.get("role") == "user" else "助手"
        content = (message.get("content") or "").strip()
        if content:
            lines.append(f"{role}：{content[:800]}")
    return "\n".join(lines) or "（无）"


def extractive_answer(sources: list[dict]) -> str:
    if not sources:
        return "当前知识库中没有检索到可用资料，暂时无法回答这个问题。"
    parts = [EXTRACTIVE_NOTICE]
    for source in sources[:4]:
        heading = source.get("heading_path") or source.get("document_title") or "相关资料"
        content = (source.get("content") or "").strip()
        if len(content) > 700:
            content = content[:700].rstrip() + "…"
        parts.append(f"**[{source['index']}] {heading}**\n\n{content}\n")
    return "\n".join(parts)
