
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
LABEL org.opencontainers.image.source=https://github.com/whiffymuffinz/whiffy-containers

RUN apt-get update && \
    apt-get install -y \
    fonts-noto-core \
    fonts-noto-cjk \
    fontconfig \
    libgl1 \
    libglib2.0-0 \
    curl && \
    fc-cache -fv && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# renovate: datasource=pypi depName=mineru
ARG MINERU_VERSION=4.3.0
RUN pip install --no-cache-dir "mineru[api]==${MINERU_VERSION}"


ENV MINERU_MODEL_SOURCE=local \
    ORT_DISABLE_TELEMETRY=1 \
    MINERU_TELEMETRY_DISABLED=1

RUN useradd --uid 568 --create-home --shell /usr/sbin/nologin mineru && \
    mkdir /workspace && chown 568:568 /workspace

WORKDIR /workspace

USER 568

EXPOSE 8000/tcp

CMD ["mineru-api", "--host", "0.0.0.0"]
