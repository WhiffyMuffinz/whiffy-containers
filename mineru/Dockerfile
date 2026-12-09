# MinerU 4.x parse API, CPU-only, linux/amd64. Runs `mineru-api` against a
# remote SGLang VLM over HTTP. No GPU libraries, no local VLM engine, no model
# weights in the image; the ONNX small models are mounted read-only at runtime.
# Weights come from `mineru-models-download MinerU-4_models_onnx -s huggingface`.

FROM python:3.15-slim@sha256:41ffdbb4535cfbbf0217721cee1e491b961b3e72f2bd53b5504317a11f3ad381

LABEL org.opencontainers.image.source=https://github.com/whiffymuffinz/whiffy-containers

# Fonts carry CJK, Japanese, Korean, Arabic, Hebrew, Thai and Devanagari
# glyphs. The shipped OCR recognition model has a Chinese and Latin dictionary
# only, so Korean, Arabic, Devanagari and Cyrillic render but return no text;
# those scripts go through the remote VLM.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
    fonts-noto-core \
    fonts-noto-cjk \
    fontconfig \
    && rm -f \
      /usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc \
      /usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc \
    && fc-cache -fv && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# renovate: datasource=pypi depName=mineru
ARG MINERU_VERSION=4.3.0

# Prune distributions a real parse never touches. Constraints cannot do this:
# these are direct requirements of mineru, so the resolver reinstalls whatever
# a constraint hides. The removals happen after resolution.
RUN pip install --no-cache-dir uv && \
    uv pip install --system --no-cache "mineru==${MINERU_VERSION}" && \
    uv pip uninstall --system \
      gradio \
      gradio_client \
      pandas \
      modelscope \
      jieba \
      mineru-llama-cpp \
      onnxruntime-ep-webgpu && \
    uv pip uninstall --system uv pip setuptools && \
    find /usr/local/lib/python3.12/site-packages -name '__pycache__' -type d -prune -exec rm -rf {} + && \
    find /usr/local/lib/python3.12/site-packages -name '*.py[co]' -delete

ENV MINERU_MODEL_SOURCE=local \
    ORT_DISABLE_TELEMETRY=1 \
    MINERU_TELEMETRY_DISABLED=1

# MinerU writes lock files into ~/.mineru/models/.locks even when the model
# repo is mounted read-only, so that directory has to exist and be writable
# before Docker mounts over anything deeper inside it. Docker creates missing
# parents of a bind mount as root, which would leave them unwritable.
RUN useradd --uid 568 --create-home --shell /usr/sbin/nologin mineru && \
    mkdir -p /home/mineru/.mineru/models && \
    chown -R 568:568 /home/mineru/.mineru && \
    mkdir /workspace && chown 568:568 /workspace

WORKDIR /workspace

USER 568

EXPOSE 8000/tcp

CMD ["mineru-api", "--host", "0.0.0.0"]
