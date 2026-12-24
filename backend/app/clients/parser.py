from __future__ import annotations

import asyncio
import io
import logging
import mimetypes
import os
import tempfile
import time
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

import httpx
import pymupdf as fitz
import pymupdf4llm

from ..config import settings

logger = logging.getLogger(__name__)


class ParserError(RuntimeError):
    pass


@dataclass
class ParseResult:
    markdown: str
    assets: dict[str, bytes] = field(default_factory=dict)
    parser: str = "pymupdf"
    page_count: int = 0
    metadata: dict = field(default_factory=dict)


class MinerUClient:
    def __init__(self) -> None:
        self._client: httpx.AsyncClient | None = None
        self._lock = asyncio.Lock()
        self._last_probe: tuple[float, bool, str] = (0.0, False, "")

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            async with self._lock:
                if self._client is None:
                    self._client = httpx.AsyncClient(
                        base_url=settings.mineru_url.rstrip("/"),
                        timeout=httpx.Timeout(settings.mineru_timeout, connect=5.0),
                    )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def health(self, *, cache_seconds: float = 30.0) -> tuple[bool, str]:
        elapsed = time.monotonic() - self._last_probe[0]
        if elapsed < cache_seconds:
            return self._last_probe[1], self._last_probe[2]
        try:
            client = await self._get_client()
            response = await client.get(
                "/health", timeout=settings.parser_health_timeout
            )
            ok = response.status_code == 200
            detail = (
                response.json().get("detail", "ok")
                if ok
                else f"HTTP {response.status_code}"
            )
        except Exception as exc:
            ok, detail = False, str(exc)[:160]
        self._last_probe = (time.monotonic(), ok, detail)
        return ok, detail

    async def convert(self, filename: str, data: bytes) -> ParseResult:
        client = await self._get_client()
        mime = mimetypes.guess_type(filename)[0] or "application/pdf"
        try:
            response = await client.post(
                "/convert",
                files={"file": (filename, data, mime)},
                timeout=settings.mineru_timeout,
            )
        except httpx.HTTPError as exc:
            raise ParserError(f"MinerU 请求失败：{exc}") from exc
        if response.status_code >= 400:
            raise ParserError(
                f"MinerU 转换失败（HTTP {response.status_code}）：{response.text[:300]}"
            )
        content_type = response.headers.get("content-type", "")
        if "application/zip" not in content_type:
            raise ParserError(f"MinerU 返回了未知格式：{content_type}")
        return self._read_zip(response.content)

    @staticmethod
    def _read_zip(data: bytes) -> ParseResult:
        if len(data) > 200 * 1024 * 1024:
            raise ParserError("MinerU 返回的压缩包过大")
        try:
            archive = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile as exc:
            raise ParserError("MinerU 返回的压缩包损坏") from exc

        files: dict[str, bytes] = {}
        total = 0
        with archive:
            infos = archive.infolist()
            if len(infos) > 300:
                raise ParserError("MinerU 返回的文件数量异常")
            for info in infos:
                if info.is_dir():
                    continue
                pure = PurePosixPath(info.filename)
                if pure.is_absolute() or ".." in pure.parts:
                    continue
                if info.file_size > 60 * 1024 * 1024:
                    continue
                total += info.file_size
                if total > 180 * 1024 * 1024:
                    raise ParserError("MinerU 返回内容超过大小限制")
                with archive.open(info) as source:
                    files[str(pure)] = source.read()

        markdown_candidates = [
            (path, content)
            for path, content in files.items()
            if path.lower().endswith((".md", ".markdown"))
        ]
        if not markdown_candidates:
            raise ParserError("MinerU 未返回 Markdown 文件")
        markdown_path, markdown_bytes = max(
            markdown_candidates, key=lambda item: len(item[1])
        )
        markdown = markdown_bytes.decode("utf-8", errors="replace")
        md_parent = str(PurePosixPath(markdown_path).parent)
        if md_parent == ".":
            md_parent = ""

        assets: dict[str, bytes] = {}
        for path, content in files.items():
            if path == markdown_path or path.lower().endswith((".md", ".markdown")):
                continue
            assets[path] = content
            if md_parent and path.startswith(md_parent + "/"):
                assets[path[len(md_parent) + 1 :]] = content
            assets[PurePosixPath(path).name] = content

        return ParseResult(
            markdown=markdown,
            assets=assets,
            parser="mineru",
            metadata={"markdown_path": markdown_path},
        )


class ParserService:
    def __init__(self) -> None:
        self.mineru = MinerUClient()
        self._mineru_down_until = 0.0

    async def close(self) -> None:
        await self.mineru.close()

    async def parse(self, filename: str, data: bytes) -> ParseResult:
        ext = Path(filename).suffix.lower()
        if ext in {".md", ".markdown"}:
            return ParseResult(
                markdown=_decode_text(data),
                parser="markdown",
                metadata={"filename": filename},
            )
        if ext == ".txt":
            return ParseResult(
                markdown=_decode_text(data),
                parser="text",
                metadata={"filename": filename},
            )
        if ext != ".pdf":
            raise ParserError("仅支持 PDF、Markdown 和 TXT 文件")

        mode = settings.parser_mode.lower()
        if mode == "mineru":
            result = await self.mineru.convert(filename, data)
            result.page_count = _pdf_page_count(data)
            return result

        if mode == "auto" and time.monotonic() >= self._mineru_down_until:
            ok, detail = await self.mineru.health(cache_seconds=20)
            if ok:
                try:
                    result = await self.mineru.convert(filename, data)
                    result.page_count = _pdf_page_count(data)
                    return result
                except Exception as exc:
                    logger.warning("MinerU failed, falling back to PyMuPDF: %s", exc)
                    self._mineru_down_until = time.monotonic() + 60
            else:
                logger.info("MinerU unavailable (%s); using PyMuPDF fallback", detail)
                self._mineru_down_until = time.monotonic() + 60

        return await asyncio.to_thread(_parse_with_pymupdf, filename, data)

    async def health(self) -> tuple[bool, str]:
        return await self.mineru.health(cache_seconds=5)


def _decode_text(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _pdf_page_count(data: bytes) -> int:
    try:
        with fitz.open(stream=data, filetype="pdf") as doc:
            return int(doc.page_count)
    except Exception:
        return 0


def _parse_with_pymupdf(filename: str, data: bytes) -> ParseResult:
    suffix = Path(filename).suffix or ".pdf"
    with tempfile.TemporaryDirectory(prefix="tagrag_pdf_") as temp_dir:
        pdf_path = os.path.join(temp_dir, f"source{suffix}")
        with open(pdf_path, "wb") as target:
            target.write(data)
        image_dir = os.path.join(temp_dir, "images")
        os.makedirs(image_dir, exist_ok=True)
        try:
            markdown = pymupdf4llm.to_markdown(
                pdf_path,
                write_images=True,
                image_path=image_dir,
                image_format="png",
                dpi=130,
                page_chunks=False,
            )
        except Exception as exc:
            raise ParserError(f"PDF 解析失败：{exc}") from exc

        page_count = 0
        try:
            with fitz.open(stream=data, filetype="pdf") as doc:
                page_count = int(doc.page_count)
        except Exception:
            pass

        assets: dict[str, bytes] = {}
        if os.path.isdir(image_dir):
            for name in os.listdir(image_dir):
                path = os.path.join(image_dir, name)
                if os.path.isfile(path):
                    with open(path, "rb") as source:
                        assets[name] = source.read()

        if not markdown.strip():
            raise ParserError(
                "PDF 未提取到文本，可能是扫描件。请启用 MinerU 解析服务后重新处理。"
            )
        return ParseResult(
            markdown=markdown,
            assets=assets,
            parser="pymupdf",
            page_count=page_count,
            metadata={"filename": filename},
        )


parser_service = ParserService()
