from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import AsyncIterator

import httpx

from ..config import settings

logger = logging.getLogger(__name__)


class LLMError(RuntimeError):
    pass


class LLMClient:
    def __init__(self) -> None:
        self._client: httpx.AsyncClient | None = None
        self._lock = asyncio.Lock()

    @property
    def configured(self) -> bool:
        return settings.llm_configured

    def _endpoint(self) -> str:
        base = settings.llm_base_url.rstrip("/")
        if base.endswith("/chat/completions"):
            return base
        return f"{base}/chat/completions"

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            async with self._lock:
                if self._client is None:
                    self._client = httpx.AsyncClient(
                        timeout=httpx.Timeout(settings.llm_timeout, connect=10.0)
                    )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if settings.llm_api_key:
            headers["Authorization"] = f"Bearer {settings.llm_api_key}"
        return headers

    def _payload(
        self,
        messages: list[dict],
        *,
        stream: bool,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> dict:
        return {
            "model": settings.llm_model,
            "messages": messages,
            "stream": stream,
            "temperature": (
                settings.llm_temperature if temperature is None else temperature
            ),
            "max_tokens": max_tokens or settings.llm_max_tokens,
        }

    async def complete(
        self,
        messages: list[dict],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        retries: int = 1,
    ) -> str:
        if not self.configured:
            raise LLMError("LLM 未配置")
        client = await self._get_client()
        last_error: Exception | None = None
        for attempt in range(retries + 1):
            try:
                response = await client.post(
                    self._endpoint(),
                    headers=self._headers(),
                    json=self._payload(
                        messages,
                        stream=False,
                        temperature=temperature,
                        max_tokens=max_tokens,
                    ),
                )
                if response.status_code >= 400:
                    raise LLMError(
                        f"LLM HTTP {response.status_code}: {response.text[:400]}"
                    )
                data = response.json()
                return str(data["choices"][0]["message"].get("content") or "")
            except (httpx.HTTPError, KeyError, ValueError, LLMError) as exc:
                last_error = exc
                if attempt < retries:
                    await asyncio.sleep(1.0)
        raise LLMError(str(last_error or "LLM 调用失败"))

    async def stream(
        self,
        messages: list[dict],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> AsyncIterator[str]:
        if not self.configured:
            raise LLMError("LLM 未配置")
        client = await self._get_client()
        async with client.stream(
            "POST",
            self._endpoint(),
            headers=self._headers(),
            json=self._payload(
                messages,
                stream=True,
                temperature=temperature,
                max_tokens=max_tokens,
            ),
        ) as response:
            if response.status_code >= 400:
                body = (await response.aread()).decode("utf-8", errors="replace")
                raise LLMError(f"LLM HTTP {response.status_code}: {body[:400]}")
            content_type = response.headers.get("content-type", "")
            if "text/event-stream" not in content_type:
                raw = (await response.aread()).decode("utf-8", errors="replace")
                try:
                    data = json.loads(raw)
                    content = data["choices"][0]["message"].get("content") or ""
                except (ValueError, KeyError, TypeError) as exc:
                    raise LLMError("LLM 返回了无法解析的响应") from exc
                if content:
                    yield content
                return
            async for line in response.aiter_lines():
                line = line.strip()
                if not line or not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if payload == "[DONE]":
                    break
                try:
                    data = json.loads(payload)
                except ValueError:
                    continue
                choices = data.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                content = delta.get("content")
                if content:
                    yield str(content)

    async def complete_json(self, system: str, user: str) -> dict | None:
        if not self.configured:
            return None
        try:
            raw = await self.complete(
                [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
                temperature=0.1,
                max_tokens=500,
                retries=1,
            )
        except Exception as exc:
            logger.warning("Query planner LLM call failed: %s", exc)
            return None
        raw = raw.strip()
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except ValueError:
            match = re.search(r"\{.*\}", raw, re.S)
            if not match:
                return None
            try:
                parsed = json.loads(match.group(0))
                return parsed if isinstance(parsed, dict) else None
            except ValueError:
                return None

    async def health(self) -> tuple[bool, str]:
        if not self.configured:
            return False, "未配置（将使用抽取式降级回答）"
        # Do not burn a completion just for health. A TCP/HTTP probe is enough.
        try:
            client = await self._get_client()
            base = settings.llm_base_url.rstrip("/").removesuffix("/chat/completions")
            probe = f"{base}/models"
            response = await client.get(probe, headers=self._headers(), timeout=4.0)
            if response.status_code < 500:
                return True, f"model={settings.llm_model}"
            return False, f"HTTP {response.status_code}"
        except Exception as exc:
            return False, str(exc)[:200]


llm_client = LLMClient()
