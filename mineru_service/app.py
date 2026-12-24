from __future__ import annotations

import asyncio
import io
import logging
import os
import shlex
import shutil
import signal
import tempfile
import time
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
)
logger = logging.getLogger("mineru-service")

MINERU_BIN = os.getenv("MINERU_BIN", "mineru-kit")
MINERU_TIER = os.getenv("MINERU_TIER", "flash").strip() or "flash"
MINERU_OCR_MODE = os.getenv("MINERU_OCR_MODE", "auto").strip()
MINERU_TIMEOUT = int(os.getenv("MINERU_TIMEOUT", "1800"))
MINERU_CONCURRENCY = max(1, int(os.getenv("MINERU_CONCURRENCY", "1")))
MINERU_EXTRA_ARGS = shlex.split(os.getenv("MINERU_EXTRA_ARGS", ""))
MAX_UPLOAD_BYTES = int(os.getenv("MINERU_MAX_UPLOAD_MB", "100")) * 1024 * 1024
MAX_OUTPUT_BYTES = int(os.getenv("MINERU_MAX_OUTPUT_MB", "180")) * 1024 * 1024
MINERU_HOME = os.getenv("MINERU_HOME", "/data/mineru")
ALLOWED_EXTS = {".pdf", ".png", ".jpg", ".jpeg", ".webp"}

APP_DIR = Path(__file__).resolve().parent

_semaphore = asyncio.Semaphore(MINERU_CONCURRENCY)
_loaded_at = time.time()


def _mineru_version() -> str:
    try:
        from importlib.metadata import version

        return version("mineru")
    except Exception:
        return "unknown"


def _binary_available() -> bool:
    return shutil.which(MINERU_BIN) is not None


def _build_command(source: Path, output_md: Path) -> list[str]:
    command = [
        MINERU_BIN,
        "parse",
        str(source),
        "-o",
        str(output_md),
        "--tier",
        MINERU_TIER,
    ]
    if MINERU_OCR_MODE:
        command.extend(["--ocr-mode", MINERU_OCR_MODE])
    command.extend(MINERU_EXTRA_ARGS)
    return command


def _zip_output(output_dir: Path) -> bytes:
    files: list[Path] = []
    total = 0
    for path in sorted(output_dir.rglob("*")):
        if not path.is_file():
            continue
        size = path.stat().st_size
        total += size
        if total > MAX_OUTPUT_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"MinerU 输出超过 {MAX_OUTPUT_BYTES // (1024 * 1024)}MB 限制",
            )
        files.append(path)
    if not files:
        raise HTTPException(status_code=502, detail="MinerU 未生成任何输出文件")
    if not any(path.suffix.lower() in {".md", ".markdown"} for path in files):
        raise HTTPException(status_code=502, detail="MinerU 未生成 Markdown 文件")

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as archive:
        for path in files:
            relative = PurePosixPath(path.relative_to(output_dir).as_posix())
            if relative.is_absolute() or ".." in relative.parts:
                continue
            archive.write(path, arcname=str(relative))
    return buffer.getvalue()


async def _run_parse(source: Path, output_md: Path, work_dir: Path) -> tuple[int, str]:
    command = _build_command(source, output_md)
    logger.info("Running MinerU: %s", " ".join(shlex.quote(part) for part in command))
    env = os.environ.copy()
    env.setdefault("MINERU_HOME", MINERU_HOME)
    env.setdefault("MINERU_TELEMETRY_DISABLED", "1")
    process = await asyncio.create_subprocess_exec(
        *command,
        cwd=str(work_dir),
        env=env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=MINERU_TIMEOUT
        )
    except asyncio.TimeoutError:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await process.wait()
        raise HTTPException(
            status_code=504,
            detail=f"MinerU 解析超时（>{MINERU_TIMEOUT}s）",
        )
    output = (stdout + b"\n" + stderr).decode("utf-8", errors="replace")
    return process.returncode or 0, output[-6000:]


app = FastAPI(title="TagRAG MinerU Service", version="1.0.0")


@app.get("/")
async def root() -> dict:
    return {
        "service": "TagRAG MinerU service",
        "tier": MINERU_TIER,
        "ocr_mode": MINERU_OCR_MODE,
        "mineru_version": _mineru_version(),
    }


@app.get("/health")
async def health() -> JSONResponse:
    available = _binary_available()
    payload = {
        "status": "ok" if available else "error",
        "detail": (
            f"mineru-kit {_mineru_version()} · tier={MINERU_TIER}"
            if available
            else f"未找到可执行文件 {MINERU_BIN}"
        ),
        "binary": MINERU_BIN,
        "tier": MINERU_TIER,
        "ocr_mode": MINERU_OCR_MODE,
        "concurrency": MINERU_CONCURRENCY,
        "busy": _semaphore.locked(),
        "uptime_seconds": round(time.time() - _loaded_at, 1),
    }
    return JSONResponse(payload, status_code=200 if available else 503)


@app.post("/convert")
async def convert(file: UploadFile = File(...)) -> Response:
    if not _binary_available():
        raise HTTPException(
            status_code=503, detail=f"MinerU CLI 不可用：{MINERU_BIN}"
        )
    filename = (file.filename or "document.pdf").replace("\\", "/").split("/")[-1]
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTS:
        raise HTTPException(
            status_code=415,
            detail=f"MinerU 服务仅支持 {', '.join(sorted(ALLOWED_EXTS))}",
        )
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="文件为空")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"文件超过 {MAX_UPLOAD_BYTES // (1024 * 1024)}MB 限制",
        )

    async with _semaphore:
        started = time.perf_counter()
        with tempfile.TemporaryDirectory(prefix="mineru_") as temp:
            work_dir = Path(temp)
            source = work_dir / f"source{ext}"
            source.write_bytes(data)
            output_dir = work_dir / "out"
            output_dir.mkdir(parents=True, exist_ok=True)
            output_md = output_dir / "document.md"
            returncode, log_tail = await _run_parse(source, output_md, work_dir)
            if returncode != 0:
                logger.error("MinerU failed (%s): %s", returncode, log_tail)
                raise HTTPException(
                    status_code=502,
                    detail=f"MinerU 解析失败（exit {returncode}）：{log_tail[-1500:]}",
                )
            archive = await asyncio.to_thread(_zip_output, output_dir)
        elapsed = time.perf_counter() - started
        logger.info(
            "Converted %s (%s bytes) in %.1fs -> %s bytes zip",
            filename,
            len(data),
            elapsed,
            len(archive),
        )
        download_name = f"{Path(filename).stem or 'document'}.zip"
        encoded = quote(download_name)
        return Response(
            content=archive,
            media_type="application/zip",
            headers={
                "Content-Disposition": f"attachment; filename=\"document.zip\"; filename*=UTF-8''{encoded}",
                "X-Conversion-Time-Ms": f"{elapsed * 1000:.0f}",
            },
        )
