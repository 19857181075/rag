from __future__ import annotations

from dataclasses import dataclass, field

from langchain_text_splitters import (
    MarkdownHeaderTextSplitter,
    RecursiveCharacterTextSplitter,
)

from .text import clean_space, normalize_markdown

_HEADERS = [
    ("#", "h1"),
    ("##", "h2"),
    ("###", "h3"),
    ("####", "h4"),
]

# Chinese-aware separators. Paragraph breaks first, then sentence punctuation,
# then clauses; this keeps table rows and short list items mostly intact.
_SEPARATORS = ["\n\n", "\n", "。", "！", "？", "；", "，", " ", ""]


@dataclass
class ChildSpec:
    content: str
    heading: str
    heading_path: str
    char_count: int
    chunk_index: int = 0


@dataclass
class ParentSpec:
    content: str
    heading: str
    heading_path: str
    char_count: int
    section_index: int
    children: list[ChildSpec] = field(default_factory=list)


@dataclass
class ChunkingResult:
    parents: list[ParentSpec]
    total_chars: int

    @property
    def child_count(self) -> int:
        return sum(len(parent.children) for parent in self.parents)


class DocumentChunker:
    """Heading-aware parent chunks plus fine-grained child chunks.

    Markdown is first split on headings. Small adjacent sections are merged up to
    the parent budget; oversized sections are split on paragraph / sentence
    boundaries. Each parent then yields overlapping children used for vector
    recall. The parent is what gets reranked and shown to the LLM, which keeps
    context coherent while child vectors stay precise.
    """

    def __init__(
        self,
        parent_size: int = 1600,
        parent_overlap: int = 120,
        child_size: int = 420,
        child_overlap: int = 60,
        min_chars: int = 60,
    ) -> None:
        self.parent_size = parent_size
        self.min_parent_size = max(120, int(parent_size * 0.35))
        self.min_chars = min_chars
        self._md_splitter = MarkdownHeaderTextSplitter(
            headers_to_split_on=_HEADERS,
            strip_headers=False,
            return_each_line=False,
        )
        self._parent_splitter = RecursiveCharacterTextSplitter(
            chunk_size=parent_size,
            chunk_overlap=parent_overlap,
            separators=_SEPARATORS,
            length_function=len,
            keep_separator=True,
        )
        self._child_splitter = RecursiveCharacterTextSplitter(
            chunk_size=child_size,
            chunk_overlap=child_overlap,
            separators=_SEPARATORS,
            length_function=len,
            keep_separator=True,
        )

    def split(self, markdown: str) -> ChunkingResult:
        markdown = normalize_markdown(markdown)
        if not markdown:
            return ChunkingResult(parents=[], total_chars=0)

        sections = self._md_splitter.split_text(markdown)
        if not sections:
            sections = []

        raw_parents = self._coalesce_sections(sections)
        parents: list[ParentSpec] = []
        for index, (content, heading_path) in enumerate(raw_parents):
            heading = heading_path.split(" > ")[-1] if heading_path else "正文"
            parent = ParentSpec(
                content=content,
                heading=heading[:255],
                heading_path=heading_path[:1024],
                char_count=len(content),
                section_index=index,
            )
            parent.children = self._split_children(parent)
            if parent.children:
                parents.append(parent)

        return ChunkingResult(
            parents=parents,
            total_chars=sum(p.char_count for p in parents),
        )

    def _coalesce_sections(self, sections: list) -> list[tuple[str, str]]:
        """Merge adjacent tiny heading sections and split oversized ones."""
        candidates: list[tuple[str, str]] = []
        buffer_content: list[str] = []
        buffer_path = ""
        buffer_len = 0

        def flush() -> None:
            nonlocal buffer_content, buffer_path, buffer_len
            text = "\n\n".join(part for part in buffer_content if part.strip()).strip()
            if text:
                candidates.append((text, buffer_path))
            buffer_content = []
            buffer_path = ""
            buffer_len = 0

        for section in sections:
            content = (section.page_content or "").strip()
            if not content:
                continue
            metadata = section.metadata or {}
            path_parts = [
                str(metadata[key]).strip()
                for key in ("h1", "h2", "h3", "h4")
                if metadata.get(key)
            ]
            heading_path = " > ".join(path_parts)
            content = normalize_markdown(content)

            if len(content) > self.parent_size * 1.25:
                flush()
                for piece in self._parent_splitter.split_text(content):
                    piece = piece.strip()
                    if piece:
                        candidates.append((piece, heading_path))
                continue

            if buffer_content and buffer_len + len(content) > self.parent_size:
                flush()

            if not buffer_content:
                buffer_path = heading_path
            buffer_content.append(content)
            buffer_len += len(content) + 2

            if buffer_len >= self.parent_size * 0.8:
                flush()

        flush()

        # A lone tiny section is still worth keeping; don't drop legal footers,
        # definitions, etc. Only discard whitespace-only sections.
        return [(text, path) for text, path in candidates if len(clean_space(text)) > 0]

    def _split_children(self, parent: ParentSpec) -> list[ChildSpec]:
        chunks = [
            piece.strip()
            for piece in self._child_splitter.split_text(parent.content)
            if piece.strip()
        ]
        if not chunks:
            return []

        # Merge a tiny trailing chunk into its predecessor instead of indexing a
        # low-information fragment on its own.
        if len(chunks) > 1 and len(chunks[-1]) < self.min_chars:
            tail = chunks.pop()
            chunks[-1] = f"{chunks[-1]}\n\n{tail}"

        children: list[ChildSpec] = []
        for index, chunk in enumerate(chunks):
            prefix = parent.heading_path.strip()
            content = f"{prefix}\n\n{chunk}" if prefix and prefix not in chunk else chunk
            children.append(
                ChildSpec(
                    content=content,
                    heading=parent.heading,
                    heading_path=parent.heading_path,
                    char_count=len(content),
                    chunk_index=index,
                )
            )
        return children
