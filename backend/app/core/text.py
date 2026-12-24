from __future__ import annotations

import logging
import re
import unicodedata
from pathlib import Path

import jieba

jieba.setLogLevel(logging.WARNING)

_PUNCT_RE = re.compile(r"[\s　!-/:-@\[-`{-~，。！？；：、“”‘’（）【】《》〈〉·—…￥]+")
_MULTI_WS_RE = re.compile(r"\s+")
_MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+\"([^\"]*)\")?\)")

STOPWORDS: frozenset[str] = frozenset(
    {
        "的",
        "了",
        "和",
        "与",
        "及",
        "或",
        "是",
        "在",
        "有",
        "为",
        "对",
        "将",
        "把",
        "被",
        "而",
        "也",
        "就",
        "都",
        "这",
        "那",
        "其",
        "之",
        "于",
        "以",
        "并",
        "等",
        "一个",
        "什么",
        "怎么",
        "如何",
        "哪些",
        "哪个",
        "是否",
        "可以",
        "需要",
        "关于",
        "请问",
        "一下",
        "我们",
        "你们",
        "他们",
        "这个",
        "那个",
        "以及",
        "因为",
        "所以",
        "如果",
        "但是",
        "what",
        "how",
        "the",
        "a",
        "an",
        "is",
        "are",
        "of",
        "to",
        "and",
        "or",
        "in",
        "on",
        "for",
        "with",
    }
)


def normalize_question(text: str) -> str:
    """Canonical form for the Redis exact-match layer."""
    value = unicodedata.normalize("NFKC", text or "").casefold()
    return "".join(ch for ch in value if ch.isalnum())


def clean_space(text: str) -> str:
    return _MULTI_WS_RE.sub(" ", text or "").strip()


def tokenize(text: str, *, for_search: bool = True) -> list[str]:
    """Chinese-aware tokens for BM25. Search mode keeps sub-words useful for recall."""
    text = unicodedata.normalize("NFKC", text or "").casefold()
    tokens: list[str] = []
    cutter = jieba.cut_for_search(text) if for_search else jieba.cut(text)
    for token in cutter:
        token = token.strip()
        if not token or token in STOPWORDS:
            continue
        if not any(ch.isalnum() for ch in token):
            continue
        if len(token) == 1 and "一" <= token <= "鿿":
            continue
        tokens.append(token)
    return tokens


def token_overlap(query_tokens: list[str], doc_tokens: list[str]) -> float:
    query_set = set(query_tokens)
    if not query_set:
        return 0.0
    doc_set = set(doc_tokens)
    return len(query_set & doc_set) / len(query_set)


def safe_filename(name: str, *, fallback: str = "document") -> str:
    raw = Path(name or "").name
    raw = unicodedata.normalize("NFKC", raw)
    cleaned = re.sub(r"[^0-9A-Za-z一-鿿._-]+", "_", raw).strip("._")
    return cleaned[:180] or fallback


def compact_title(text: str, limit: int = 36) -> str:
    value = clean_space(text)
    return value if len(value) <= limit else value[: limit - 1] + "…"


def excerpt(text: str, limit: int = 180) -> str:
    value = clean_space(text)
    return value if len(value) <= limit else value[:limit] + "…"


def rewrite_markdown_images(markdown: str, url_by_path: dict[str, str]) -> str:
    """Replace local image targets produced by a parser with durable API URLs."""

    def _replace(match: re.Match[str]) -> str:
        alt, target, title = match.group(1), match.group(2), match.group(3)
        clean_target = target.split("?", 1)[0].lstrip("./")
        new_url = (
            url_by_path.get(target)
            or url_by_path.get(clean_target)
            or url_by_path.get(Path(clean_target).name)
        )
        if not new_url:
            return match.group(0)
        suffix = f' "{title}"' if title else ""
        return f"![{alt}]({new_url}{suffix})"

    return _MD_IMAGE_RE.sub(_replace, markdown)


def normalize_markdown(markdown: str) -> str:
    text = markdown.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"\n{4,}", "\n\n\n", text)
    return text.strip()


def looks_like_scanned_pdf(markdown: str) -> bool:
    plain = re.sub(r"[#>*_`\-\[\]()!|]", "", markdown)
    return len(clean_space(plain)) < 30
