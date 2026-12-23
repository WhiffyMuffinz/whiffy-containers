# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# ============================================================================
# SHARED BASE STAGE - Common build dependencies
# ============================================================================
FROM rust:1.100@sha256:d8efef4176c256ac3b3a94cb964ce570e37906df5a818b4e8a0993a886b5932f AS rust
FROM docker.io/ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS base

ARG DEBIAN_FRONTEND=noninteractive

# Install common build dependencies (shared across all builder stages)
# libclang-dev is needed by tracklang: whisper-rs-sys runs bindgen, which requires libclang's devel symlink.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && \
    apt-get install -y sudo tzdata wget ca-certificates gnupg curl tar xz-utils zstd libssl-dev apt-transport-https openssl locales libfontconfig1 libfreetype6 pciutils vainfo git cmake llvm \
    build-essential autoconf automake libtool pkg-config nasm meson ninja-build python3-dev python3-venv python3-setuptools python3-pip libvulkan1 libvulkan-dev mesa-vulkan-drivers spirv-headers glslc libavformat-dev libavfilter-dev libavdevice-dev libavcodec-dev libswscale-dev libxxhash-dev clang libclang-dev libffms2-dev

ENV PKG_CONFIG_PATH="/usr/local/lib/pkgconfig"
ENV CFLAGS="-O3 -march=x86-64-v3"
ENV CXXFLAGS="-O3 -march=x86-64-v3"




# Install Rust (needed for Av1an)
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV RUSTUP_HOME=/usr/local/rustup
ENV PATH="/usr/local/cargo/bin:${PATH}"

# Install wild linker and sccache for Rust
RUN --mount=type=cache,target=/root/.cargo/registry,sharing=locked \
    --mount=type=cache,target=/root/.cargo/git,sharing=locked \
    --mount=type=cache,target=/root/.cache/sccache,sharing=locked \
    cargo install --locked wild-linker sccache && \
    mkdir -p /root/.cargo && \
    printf '[build]\nrustc-wrapper = "/root/.cargo/bin/sccache"\n\n[target.x86_64-unknown-linux-gnu]\nlinker = "clang"\nrustflags = ["-Clink-arg=--ld-path=wild", "-Ctarget-cpu=x86-64-v3"]\n' > /root/.cargo/config.toml

# ============================================================================
# INDEPENDENT COMPONENTS - Can be built in parallel, no dependencies
# ============================================================================

# --- Stage: BtbN FFmpeg (static build) ---
FROM base AS ffmpeg-static
ARG FFMPEG_BTBN_VERSION=latest
RUN mkdir -p /opt/ffmpeg-static && \
    if [ "$FFMPEG_BTBN_VERSION" = "latest" ]; then \
    FFMPEG_URL="https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz"; \
    else \
    FFMPEG_URL="https://github.com/BtbN/FFmpeg-Builds/releases/download/${FFMPEG_BTBN_VERSION}/ffmpeg-master-${FFMPEG_BTBN_VERSION}-linux64-gpl.tar.xz"; \
    fi && \
    wget -qO- "$FFMPEG_URL" | tar -xJ -C /opt/ffmpeg-static --strip-components=1

# --- Stage: ab-av1 ---
FROM base AS ab-av1
# renovate: datasource=github-tags depName=alexheretic/ab-av1 versioning=semver-coerced
ARG AB_AV1_VERSION=v0.12.0
RUN --mount=type=cache,target=/root/.cargo/registry,sharing=locked \
    --mount=type=cache,target=/root/.cargo/git,sharing=locked \
    --mount=type=cache,target=/root/.cache/sccache,sharing=locked \
    git clone --depth 1 --branch ${AB_AV1_VERSION} https://github.com/alexheretic/ab-av1.git /tmp/ab-av1 && \
    cd /tmp/ab-av1 && \
    cargo rustc --release -- -C target-feature=+crt-static && \
    cp target/release/ab-av1 /usr/local/bin/ && \
    strip --strip-all /usr/local/bin/ab-av1 && \
    chmod +x /usr/local/bin/ab-av1 && \
    rm -rf /tmp/ab-av1

# --- Stage: dovi_tool ---
FROM base AS dovi-tool
# renovate: datasource=github-tags depName=quietvoid/dovi_tool versioning=semver-coerced
ARG DOVI_TOOL_VERSION=2.3.4
RUN --mount=type=cache,target=/root/.cargo/registry,sharing=locked \
    --mount=type=cache,target=/root/.cargo/git,sharing=locked \
    --mount=type=cache,target=/root/.cache/sccache,sharing=locked \
    git clone --depth 1 --branch ${DOVI_TOOL_VERSION} https://github.com/quietvoid/dovi_tool.git /tmp/dovi_tool && \
    cd /tmp/dovi_tool && \
    cargo rustc --release --no-default-features --features internal-font -- -C target-feature=+crt-static && \
    cp target/release/dovi_tool /usr/local/bin/ && \
    strip --strip-all /usr/local/bin/dovi_tool && \
    chmod +x /usr/local/bin/dovi_tool && \
    rm -rf /tmp/dovi_tool

# --- Stage: zimg ---
FROM base AS zimg
# renovate: datasource=github-releases depName=sekrit-twc/zimg versioning=semver-coerced
ARG ZIMG_VERSION=release-3.0.6
RUN git clone --depth 1 --branch ${ZIMG_VERSION} https://github.com/sekrit-twc/zimg.git /tmp/zimg && \
    cd /tmp/zimg && \
    git submodule update --init --recursive --depth 1 && \
    ./autogen.sh && \
    ./configure --enable-shared && \
    make -j$(nproc) && \
    make install && \
    ldconfig && \
    rm -rf /tmp/zimg

# --- Stage: svt-av1 ---
FROM base AS svt-av1
# renovate: datasource=gitlab-releases depName=AOMediaCodec/SVT-AV1 versioning=semver-coerced
ARG SVT_VERSION=v4.3.0
RUN git clone --depth 1 --branch ${SVT_VERSION} https://gitlab.com/AOMediaCodec/SVT-AV1/ /tmp/svt-av1 && \
    cd /tmp/svt-av1 && \
    cd Build/linux && \
    ./build.sh release --enable-lto --enable-pgo -xi --disable-native && \
    mkdir -p /usr/local/bin && \
    if [ -f /tmp/svt-av1/Bin/Release/SvtAv1EncApp ]; then cp /tmp/svt-av1/Bin/Release/SvtAv1EncApp /usr/local/bin/ && strip --strip-all /usr/local/bin/SvtAv1EncApp; fi && \
    rm -rf /tmp/svt-av1

# --- Stage: tracklang (Rust; system FFmpeg dev libs + whisper.cpp with Vulkan) ---
FROM base AS tracklang
# renovate: datasource=github-tags depName=WhiffyMuffinz/tracklang versioning=semver
ARG TRACKLANG_VERSION=v0.3.1
# Vendored ggml (via whisper-rs-sys) defaults GGML_NATIVE=ON, which compiles
# ggml-cpu with bare -march=native and bakes the BUILD HOST's ISA into the
# image (built on AVX-512 hosts -> SIGILL on e.g. Zen2). OFF makes ggml-cpu
# use explicit, host-independent feature flags (AVX2-class).
ENV GGML_NATIVE=OFF
RUN --mount=type=cache,target=/root/.cargo/registry,sharing=locked \
    --mount=type=cache,target=/root/.cargo/git,sharing=locked \
    --mount=type=cache,target=/root/.cache/sccache,sharing=locked \
    git clone --depth 1 --branch ${TRACKLANG_VERSION} https://github.com/WhiffyMuffinz/tracklang.git /tmp/tracklang && \
    cd /tmp/tracklang && \
    cargo build --release -p tracklang --features vulkan && \
    install -m 0755 target/release/tracklang /usr/local/bin/tracklang && \
    strip --strip-all /usr/local/bin/tracklang && \
    rm -rf /tmp/tracklang

# --- Stage: whisper model (independent of base; only needs a downloader; used by tracklang) ---
FROM docker.io/alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS whisper-model
ARG WHISPER_MODEL_SHA256=42a1ffcbe4167d224232443396968db4d02d4e8e87e213d3ee2e03095dea6502
ARG WHISPER_MODEL_URL=https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium-q8_0.bin
RUN mkdir -p /opt/whisper/models && \
    (for i in 1 2 3; do \
        wget -q -T 60 "${WHISPER_MODEL_URL}" -O /opt/whisper/models/ggml-medium-q8_0.bin && break || { [ "$i" = 3 ] && exit 1; sleep 5; }; \
    done) && \
    echo "${WHISPER_MODEL_SHA256}  /opt/whisper/models/ggml-medium-q8_0.bin" | sha256sum -c -

# --- Stage: av-scenechange ---
FROM base AS av-scenechange
# renovate: datasource=github-releases depName=rust-av/av-scenechange versioning=semver-coerced
ARG AV_SCENECHANGE_VERSION=v0.24.1
RUN --mount=type=cache,target=/root/.cargo/registry,sharing=locked \
    --mount=type=cache,target=/root/.cargo/git,sharing=locked \
    --mount=type=cache,target=/root/.cache/sccache,sharing=locked \
    git clone --depth 1 --branch ${AV_SCENECHANGE_VERSION} https://github.com/rust-av/av-scenechange.git /tmp/av-scenechange && \
    cd /tmp/av-scenechange && \
    cargo build --release --features ffms2 && \
    cp target/release/av-scenechange /usr/local/bin/ && \
    strip --strip-all /usr/local/bin/av-scenechange && \
    chmod +x /usr/local/bin/av-scenechange && \
    rm -rf /tmp/av-scenechange

# ============================================================================
# DEPENDENT COMPONENTS - Build after their dependencies
# ============================================================================

# --- Stage: VapourSynth (depends on zimg) ---
FROM zimg AS vapoursynth
# renovate: datasource=github-tags depName=vapoursynth/vapoursynth versioning=regex:^R(?<major>\d+)$
ARG VAPOURSYNTH_VERSION=R82
# Install Python packages needed for VapourSynth
RUN pip install -U cython --break-system-packages
RUN git clone --depth 1 --branch ${VAPOURSYNTH_VERSION} https://github.com/vapoursynth/vapoursynth.git /tmp/vapoursynth && \
    cd /tmp/vapoursynth && \
    PKG_CONFIG_PATH="/usr/local/lib/pkgconfig" pip install . --break-system-packages && \
    ldconfig && \
    ln -sf /usr/local/lib/python3.14/dist-packages/vapoursynth/libvapoursynth.so.4 /usr/local/lib/libvapoursynth.so.4 && \
    ln -sf /usr/local/lib/python3.14/dist-packages/vapoursynth/libvapoursynth.so.4 /usr/local/lib/libvapoursynth.so && \
    ln -sf /usr/local/lib/python3.14/dist-packages/vapoursynth/libvsscript.so /usr/local/lib/libvsscript.so && \
    ln -sf /usr/local/lib/python3.14/dist-packages/vapoursynth/libvsscript.so /usr/local/lib/libvapoursynth-script.so && \
    ldconfig && \
    rm -rf /tmp/vapoursynth
# Drop build-time-only files so they don't leak into the final image via COPY.
# (Separate RUN for clarity; this is a builder stage so the extra layer costs
# nothing in the final image.)
RUN pip uninstall -y cython --break-system-packages && \
    rm -rf /usr/local/lib/python3.14/dist-packages/Cython* /usr/local/lib/python3.14/dist-packages/cython* /usr/local/lib/python3.14/dist-packages/pyximport* && \
    find /usr/local/lib/python3.14/dist-packages -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null || true; \
    rm -f /usr/local/lib/*.a /usr/local/lib/*.la

# --- Stage: BestSource (depends on vapoursynth) ---
FROM vapoursynth AS bestsource
# renovate: datasource=github-tags depName=vapoursynth/bestsource versioning=regex:^R(?<major>\d+)$
ARG BESTSOURCE_VERSION=R21
RUN git clone --depth 1 --branch ${BESTSOURCE_VERSION} https://github.com/vapoursynth/bestsource.git /tmp/bestsource --no-recurse-submodules && \
    cd /tmp/bestsource && \
    git config --file .gitmodules submodule.libp2p.url https://github.com/sekrit-twc/libp2p.git && \
    git submodule update --init --recursive --depth 1 && \
    meson setup build || (cat build/meson-logs/meson-log.txt && exit 1) && \
    ninja -C build && \
    ninja -C build install && \
    rm -rf /tmp/bestsource

# --- Stage: Vship GPU SSIM2 (depends on vapoursynth + CUDA) ---
FROM vapoursynth AS vship
# renovate: datasource=forgejo-releases depName=Line-fr/Vship registryUrl=https://codeberg.org versioning=semver-coerced
ARG VSHIP_VERSION=v5.1.2
RUN git clone --depth 1 --branch ${VSHIP_VERSION} https://codeberg.org/Line-fr/Vship.git /tmp/Vship && \
    cd /tmp/Vship && \
    make build BACKEND=Vulkan && \
    make install PREFIX=/usr && \
    mkdir -p /usr/local/lib/vapoursynth && \
    cp libvship*.so /usr/local/lib/vapoursynth/ 2>/dev/null || true && \
    rm -rf /tmp/Vship

# --- Stage: Av1an (depends on Rust + VapourSynth) ---
FROM vapoursynth AS av1an
# renovate: datasource=github-tags depName=master-of-zen/Av1an versioning=semver-coerced
ARG AV1AN_VERSION=v0.6.0
RUN --mount=type=cache,target=/root/.cargo/registry,sharing=locked \
    --mount=type=cache,target=/root/.cargo/git,sharing=locked \
    --mount=type=cache,target=/root/.cache/sccache,sharing=locked \
    git clone --depth 1 --branch ${AV1AN_VERSION} https://github.com/master-of-zen/Av1an.git /tmp/Av1an && \
    cd /tmp/Av1an && \
    export LD_LIBRARY_PATH="/usr/local/lib:${LD_LIBRARY_PATH}" && \
    export PKG_CONFIG_PATH="/usr/local/lib/pkgconfig:${PKG_CONFIG_PATH}" && \
    export VAPOURSYNTH_LIB_DIR="/usr/local/lib" && \
    cargo build --release && \
    cp target/release/av1an /usr/local/bin/ && \
    strip --strip-all /usr/local/bin/av1an && \
    chmod +x /usr/local/bin/av1an && \
    rm -rf /tmp/Av1an

# ============================================================================
# FINAL RUNTIME STAGE
# ============================================================================
FROM docker.io/ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd  AS final

ARG DEBIAN_FRONTEND=noninteractive

# Install runtime packages
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && \
    apt-get install -y --no-install-recommends \
    wget curl gnupg ca-certificates python3 libpython3.14 libffms2-5 libgomp1 rar unrar imagemagick mkvtoolnix libegl1 libvulkan1 mesa-vulkan-drivers && \
    mkdir -p /usr/local/lib/vapoursynth && \
    ln -s /usr/lib/x86_64-linux-gnu/libffms2.so.5 /usr/local/lib/vapoursynth/libffms2.so && \
    rm -rf /tmp/* /var/tmp/* /usr/share/doc/* /usr/share/man/* /var/log/*

COPY --from=mcr.microsoft.com/dotnet/aspnet:10.0@sha256:48d998547a4ababd526e52f9d11420393ca8671648025978813ec7f46feae8b4 /usr/share/dotnet /dotnet

RUN ln -s /dotnet/dotnet /usr/bin/dotnet

# Install Jellyfin FFmpeg (System Default)
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    curl -fsSL https://repo.jellyfin.org/debian/jellyfin_team.gpg.key | gpg --dearmor --batch --yes -o /etc/apt/trusted.gpg.d/debian-jellyfin.gpg && \
    echo "deb [arch=$(dpkg --print-architecture)] https://repo.jellyfin.org/ubuntu $(awk -F'=' '/^VERSION_CODENAME=/{ print $NF }' /etc/os-release) main" | tee /etc/apt/sources.list.d/jellyfin.list && \
    apt-get update && \
    apt-get install -y jellyfin-ffmpeg8 && \
    rm -rf /tmp/* /var/tmp/* /usr/share/doc/* /usr/share/man/* /var/log/* && \
    ln -s /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/local/bin/ffmpeg && \
    ln -s /usr/lib/jellyfin-ffmpeg/ffprobe /usr/local/bin/ffprobe

# Only bin/ffmpeg is used at runtime 
COPY --from=ffmpeg-static /opt/ffmpeg-static/bin/ffmpeg /opt/ffmpeg-static/bin/ffmpeg
COPY --from=ffmpeg-static /opt/ffmpeg-static/presets /opt/ffmpeg-static/presets
COPY --from=ab-av1 /usr/local/bin/ab-av1 /usr/local/bin/ab-av1 
# ab-av1 path is for the script to detect like it's from the dockermod
RUN mkdir -p /app/common/ab-av1 && \
    ln -s /usr/local/bin/ab-av1 /app/common/ab-av1/ab-av1 && \
    ln -s /usr/lib/jellyfin-ffmpeg/ffprobe /app/common/ab-av1/ffprobe && \
    printf '#!/bin/bash\nif [[ "$@" =~ libvmaf|libsvtav1|xpsnr|libaom-av1 ]]; then\n    /opt/ffmpeg-static/bin/ffmpeg "$@"\nelse\n    /usr/lib/jellyfin-ffmpeg/ffmpeg "$@"\nfi\nexit $?\n' \
    > /app/common/ab-av1/ffmpeg && \
    chmod +x /app/common/ab-av1/ffmpeg

COPY --from=dovi-tool /usr/local/bin/dovi_tool /usr/local/bin/dovi_tool
COPY --from=svt-av1 /usr/local/bin/SvtAv1EncApp /usr/local/bin/SvtAv1EncApp
COPY --from=av1an /usr/local/bin/av1an /usr/local/bin/av1an
COPY --from=av-scenechange /usr/local/bin/av-scenechange /usr/local/bin/av-scenechange
COPY --from=tracklang /usr/local/bin/tracklang /usr/local/bin/tracklang
COPY --from=whisper-model /opt/whisper /opt/whisper
COPY --from=vapoursynth /usr/local/bin/vspipe /usr/local/bin/vspipe
COPY --from=vapoursynth /usr/local/bin/vapoursynth /usr/local/bin/vapoursynth

# Copy compiled libraries from vapoursynth stage (includes zimg, vapoursynth, bestsource)
COPY --from=vapoursynth /usr/local/lib /usr/local/lib
COPY --from=bestsource /usr/local/lib/python3/dist-packages/vapoursynth/plugins/libbestsource.so /usr/local/lib/vapoursynth/bestsource.so

# Copy Vship VapourSynth plugins
COPY --from=vship /usr/local/lib/vapoursynth/ /usr/local/lib/vapoursynth/

# Copy Python packages (VapourSynth bindings; already covered by the /usr/local/lib
# copy above, which includes the python3.14 dist-packages)

# Configure VapourSynth runtime (maps all libvsscript load paths to this Python installation).
# NOTE: keep all three keys: `vapoursynth config` only writes the dist-packages
# path, but av1an loads libvsscript via /usr/local/lib and fails without those keys.
# NOTE: ldconfig must run first so libzimg/libvapoursynth in /usr/local/lib are findable
RUN ldconfig && python3 - <<'EOF'
import os
import sys
from vapoursynth._utils import _find_python_symbol_path, _mangle_vsscript_key, _get_vapoursynth_config_path, _escape_toml_string

py = sys.executable
pylib = _find_python_symbol_path()
mtime = int(os.stat(py).st_mtime)

cfg = {}
for vss in ["/usr/local/lib/python3.14/dist-packages/vapoursynth/libvsscript.so",
            "/usr/local/lib/libvsscript.so",
            "/usr/local/lib/libvapoursynth-script.so"]:
    cfg[_mangle_vsscript_key(vss)] = [py, pylib, mtime]

cfg_path = _get_vapoursynth_config_path()
cfg_path.parent.mkdir(parents=True, exist_ok=True)
with open(cfg_path, "w") as f:
    for key in cfg:
        f.write(f"{_escape_toml_string(key)} = [{_escape_toml_string(cfg[key][0])},{_escape_toml_string(cfg[key][1])},{cfg[key][2]}]\n")
EOF

# Update library cache
RUN ldconfig

# Set environment variables
ENV NVIDIA_DRIVER_CAPABILITIES=compute,video,utility
ENV NVIDIA_VISIBLE_DEVICES=all
ENV DOTNET_ROOT=/dotnet
ENV DOTNET_CLI_TELEMETRY_OPTOUT=true
# Extra VapourSynth plugin search path (ffms2, bestsource, vship)
ENV VAPOURSYNTH_EXTRA_PLUGIN_PATH=/usr/local/lib/vapoursynth
# Add BtbN FFmpeg to PATH (after /usr/local/bin so Jellyfin version is default)
ENV PATH=/dotnet:/dotnet/tools:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/ffmpeg-static/bin
# Default whisper model for tracklang (language detection)
ENV WHISPER_MODEL=/opt/whisper/models/ggml-medium-q8_0.bin

# Copy application code from the appdata stage
COPY --from=revenz/fileflows:26.12@sha256:f80cdc5cfcea81a635f90ac083424ef2b2acabd93f6b6c6c70b36eaab3d56d91 /app /app

# makes entrypoint create a homedir for the fileflows user so dotnet can create its mutex or something
RUN sed -i 's/useradd -r -u/useradd -r -m -u/' /app/docker-entrypoint.sh

# Make entrypoint script executable
RUN chmod +x /app/docker-entrypoint.sh

# Expose port
EXPOSE 5000/tcp

# Set working directory
WORKDIR /app

# Set entrypoint
ENTRYPOINT ["/app/docker-entrypoint.sh"]
