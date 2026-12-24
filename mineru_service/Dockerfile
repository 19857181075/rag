FROM python:3.12-slim

ARG PIP_INDEX_URL=https://pypi.org/simple
ARG DEBIAN_MIRROR=

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MINERU_HOME=/data/mineru \
    MINERU_TELEMETRY_DISABLED=1 \
    HF_HOME=/data/huggingface \
    HF_HUB_DISABLE_TELEMETRY=1

RUN if [ -n "$DEBIAN_MIRROR" ]; then \
        for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.sources; do \
            if [ -f "$f" ]; then \
                sed -i "s|http://deb.debian.org|$DEBIAN_MIRROR|g" "$f"; \
            fi; \
        done; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
        fonts-noto-cjk \
        curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN pip install --upgrade pip setuptools wheel --index-url "$PIP_INDEX_URL" \
    && pip install --index-url "$PIP_INDEX_URL" -r requirements.txt

COPY app.py ./

RUN mkdir -p /data/mineru /data/huggingface

EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=5 \
    CMD curl -fsS http://127.0.0.1:8001/health || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1", "--timeout-keep-alive", "120"]
