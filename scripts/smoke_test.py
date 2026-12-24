#!/usr/bin/env python3
"""End-to-end smoke test for a running TagRAG stack.

The script creates a temporary knowledge base, uploads a small Markdown file,
waits for indexing, exercises the QA layer, retrieval inspection and streaming
chat, then removes everything it created.

Usage:
    python scripts/smoke_test.py
    python scripts/smoke_test.py --base-url http://127.0.0.1:8000 --wait 600
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

DEFAULT_TIMEOUT = 600
SAMPLE_MARKDOWN = """# 雨涛演示手册

## 退款政策

雨涛演示商店支持在购买后 7 天内无理由退款。
申请退款时需要在订单详情页提交订单号，并保持商品完好。
审核通过后，退款将在 3 到 5 个工作日内原路退回。

## 发票说明

电子发票可以在订单详情页自助开具，开具后会发送到预留邮箱。
如需纸质发票，请联系人工客服登记。
"""


class SmokeError(RuntimeError):
    pass


def request_json(
    method: str,
    url: str,
    *,
    payload: dict | None = None,
    timeout: float = 120,
) -> Any:
    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:1200]
        raise SmokeError(f"{method} {url} -> HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise SmokeError(f"{method} {url} 无法连接：{exc.reason}") from exc
    if not body:
        return None
    try:
        return json.loads(body)
    except ValueError as exc:
        raise SmokeError(f"{method} {url} 返回了非 JSON 内容：{body[:300]}") from exc


def upload_markdown(
    base_url: str,
    kb_id: str,
    tag_ids: list[str],
    filename: str,
    content: str,
) -> dict:
    boundary = f"----tagrag{uuid.uuid4().hex}"
    body = bytearray()

    def field(name: str, value: str) -> None:
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode()
        )
        body.extend(value.encode("utf-8"))
        body.extend(b"\r\n")

    field("kb_id", kb_id)
    for tag_id in tag_ids:
        field("tag_ids", tag_id)
    body.extend(f"--{boundary}\r\n".encode())
    body.extend(
        (
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            "Content-Type: text/markdown\r\n\r\n"
        ).encode()
    )
    body.extend(content.encode("utf-8"))
    body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())

    request = urllib.request.Request(
        f"{base_url}/api/v1/documents",
        data=bytes(body),
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:1200]
        raise SmokeError(f"上传文档失败 HTTP {exc.code}: {detail}") from exc


def wait_for_health(base_url: str, seconds: int) -> dict:
    deadline = time.monotonic() + seconds
    last: dict | None = None
    while time.monotonic() < deadline:
        try:
            last = request_json("GET", f"{base_url}/api/v1/system/health", timeout=30)
        except SmokeError as exc:
            print(f"  · 健康检查暂不可用：{exc}")
            time.sleep(5)
            continue
        components = {item["name"]: item for item in last.get("components", [])}
        model = components.get("Model Service", {})
        model_detail = str(model.get("detail", ""))
        print(
            "  · 服务状态："
            + ", ".join(
                f"{name}={item.get('status')}" for name, item in components.items()
            )
        )
        if model.get("status") == "ok" and "ready" in model_detail.lower():
            # Only warm up once the model service reports ready. Calling it
            # while the first-run download is still in flight would block
            # until the model client's 600s timeout and fail the smoke test.
            print("  · 预热模型…")
            warm = request_json(
                "POST", f"{base_url}/api/v1/system/warmup", timeout=900
            )
            if not warm.get("ok"):
                raise SmokeError(f"模型预热失败：{warm.get('detail')}")
            print(f"  · {warm.get('detail')}")
            return last
        if "error" in model_detail.lower():
            raise SmokeError(f"模型服务异常：{model_detail}")
        time.sleep(10)
    raise SmokeError(
        "模型服务在等待时间内未就绪。首次启动需要下载 BGE-M3 与 reranker，"
        "请查看 `docker compose logs -f models`，或先调用系统 warmup。"
        f"最后一次健康状态：{json.dumps(last, ensure_ascii=False)[:800]}"
    )


def wait_for_document(base_url: str, document_id: str, seconds: int = 600) -> dict:
    deadline = time.monotonic() + seconds
    last: dict | None = None
    while time.monotonic() < deadline:
        last = request_json(
            "GET", f"{base_url}/api/v1/documents/{document_id}", timeout=60
        )
        status = last.get("status")
        print(f"  · 文档状态：{status} {last.get('progress', 0)}% {last.get('stage', '')}")
        if status == "ready":
            return last
        if status == "failed":
            raise SmokeError(f"文档处理失败：{last.get('error_message')}")
        time.sleep(3)
    raise SmokeError(
        f"文档在等待时间内未完成索引，最后状态：{json.dumps(last, ensure_ascii=False)[:800]}"
    )


def stream_chat(base_url: str, kb_id: str, query: str) -> list[dict]:
    payload = json.dumps(
        {"kb_id": kb_id, "query": query, "tag_ids": []}, ensure_ascii=False
    ).encode("utf-8")
    request = urllib.request.Request(
        f"{base_url}/api/v1/chat/stream",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "Cache-Control": "no-cache",
        },
        method="POST",
    )
    events: list[dict] = []
    try:
        with urllib.request.urlopen(request, timeout=DEFAULT_TIMEOUT) as response:
            for raw in response:
                line = raw.decode("utf-8", errors="replace").strip()
                if not line.startswith("data:"):
                    continue
                try:
                    event = json.loads(line[5:].strip())
                except ValueError:
                    continue
                events.append(event)
                kind = event.get("type")
                if kind == "error":
                    raise SmokeError(f"对话流返回错误：{event.get('message')}")
                if kind == "done":
                    break
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:1200]
        raise SmokeError(f"对话流 HTTP {exc.code}: {detail}") from exc
    return events


def delete_quietly(method: str, url: str) -> None:
    request = urllib.request.Request(url, method=method)
    try:
        with urllib.request.urlopen(request, timeout=120):
            pass
    except Exception:  # noqa: BLE001 - cleanup should never hide the main result
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base-url",
        default="http://127.0.0.1:8000",
        help="Web/API base URL (default: http://127.0.0.1:8000)",
    )
    parser.add_argument(
        "--wait",
        type=int,
        default=600,
        help="Seconds to wait for the model service (default: 600)",
    )
    parser.add_argument(
        "--keep",
        action="store_true",
        help="Keep the temporary knowledge base for inspection",
    )
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    suffix = uuid.uuid4().hex[:6]
    kb_id: str | None = None
    created: dict[str, str] = {}

    try:
        print("[1/8] 检查服务健康状态…")
        health = wait_for_health(base_url, args.wait)
        if health.get("status") != "ok":
            print("  ! 服务整体状态不是 ok，继续执行以定位问题。")

        print("[2/8] 创建临时知识库…")
        kb = request_json(
            "POST",
            f"{base_url}/api/v1/kbs",
            payload={
                "name": f"Smoke Test {suffix}",
                "description": "由 scripts/smoke_test.py 自动创建，可安全删除。",
                "color": "#3d6b5e",
                "icon": "lab",
            },
        )
        kb_id = kb["id"]
        created["kb"] = kb_id
        print(f"  · KB {kb_id}")

        print("[3/8] 创建标签…")
        tag = request_json(
            "POST",
            f"{base_url}/api/v1/tags",
            payload={
                "kb_id": kb_id,
                "name": f"冒烟-{suffix}",
                "color": "#e8552d",
                "description": "smoke test",
            },
        )
        created["tag"] = tag["id"]
        print(f"  · Tag {tag['id']}")

        print("[4/8] 上传示例 Markdown…")
        document = upload_markdown(
            base_url,
            kb_id,
            [tag["id"]],
            f"smoke-{suffix}.md",
            SAMPLE_MARKDOWN,
        )
        created["doc"] = document["id"]
        print(f"  · Document {document['id']}")

        print("[5/8] 等待解析、切片与向量写入…")
        indexed = wait_for_document(base_url, document["id"])
        if not indexed.get("chunk_count"):
            raise SmokeError("文档没有生成任何子块")
        print(
            f"  · 已索引 {indexed.get('parent_count')} 父块 / "
            f"{indexed.get('chunk_count')} 子块"
        )

        print("[6/8] 验证 QA 高频层…")
        pair = request_json(
            "POST",
            f"{base_url}/api/v1/qa",
            payload={
                "kb_id": kb_id,
                "question": "雨涛演示商店支持几天内无理由退款？",
                "answer": "雨涛演示商店支持在购买后 7 天内无理由退款。",
                "tag_ids": [tag["id"]],
                "enabled": True,
            },
        )
        created["qa"] = pair["id"]
        qa_test = request_json(
            "POST",
            f"{base_url}/api/v1/qa/test",
            payload={
                "kb_id": kb_id,
                "query": "雨涛演示商店支持几天内无理由退款？",
                "tag_ids": [tag["id"]],
            },
        )
        if qa_test.get("route") not in {"exact", "fuzzy_bm25"}:
            raise SmokeError(f"QA 层未命中：{json.dumps(qa_test, ensure_ascii=False)[:800]}")
        print(f"  · 路由 {qa_test['route']}，答案：{qa_test.get('answer')}")
        # Remove the pair before the chat step so the stream exercises the RAG
        # path (citations) rather than the high-frequency QA shortcut.
        request_json("DELETE", f"{base_url}/api/v1/qa/{pair['id']}")
        print("  · 已删除临时 QA 对，后续对话走 RAG 层")

        print("[7/8] 验证三路召回与父块精排…")
        retrieval = request_json(
            "POST",
            f"{base_url}/api/v1/retrieval/inspect",
            payload={
                "kb_id": kb_id,
                "query": "购买后几天内可以无理由退款？",
                "tag_ids": [tag["id"]],
                "include_qa": True,
            },
            timeout=300,
        )
        if retrieval.get("retrieval_error"):
            raise SmokeError(f"检索失败：{retrieval['retrieval_error']}")
        result = retrieval.get("retrieval") or {}
        sources = result.get("sources") or []
        if not sources:
            raise SmokeError(
                "检索没有返回任何父块，请检查 rerank 阈值与模型服务。"
                f"trace={json.dumps(result.get('trace'), ensure_ascii=False)[:1200]}"
            )
        print(
            f"  · 返回 {len(sources)} 个父块，"
            f"rerank_applied={result.get('rerank_applied')}"
        )

        print("[8/8] 验证 SSE 对话链路…")
        events = stream_chat(base_url, kb_id, "退款需要几天内申请？")
        kinds = [event.get("type") for event in events]
        done = next((event for event in events if event.get("type") == "done"), None)
        if done is None:
            raise SmokeError(f"对话流没有 done 事件，收到：{kinds}")
        answer = "".join(
            event.get("content", "") for event in events if event.get("type") == "delta"
        )
        if not answer.strip():
            raise SmokeError("对话流没有生成任何回答文本")
        citations = done.get("citations") or []
        if not citations:
            raise SmokeError(
                "RAG 对话没有返回引用，可能检索父块低于 rerank 阈值。"
                f"route={done.get('route')} trace={json.dumps(done, ensure_ascii=False)[:1000]}"
            )
        print(
            f"  · SSE 事件 {len(events)} 个，引用 {len(citations)} 条，"
            f"route={done.get('route')}"
        )
        print("\n✅ 冒烟测试通过。")
        return 0
    except SmokeError as exc:
        print(f"\n❌ 冒烟测试失败：{exc}", file=sys.stderr)
        return 1
    finally:
        if kb_id and not args.keep:
            print("清理临时知识库…")
            delete_quietly("DELETE", f"{base_url}/api/v1/kbs/{kb_id}")
        elif kb_id:
            print(f"已保留临时知识库：{base_url}/#/documents (kb_id={kb_id})")


if __name__ == "__main__":
    raise SystemExit(main())
