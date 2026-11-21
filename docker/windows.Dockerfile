ARG REGISTRY=harbor.local.darkanakin41.com/docker-hub/library

FROM ${REGISTRY}/node:24-trixie-slim AS node

# Cross-compiles the Windows installer: cargo-xwin links with the MSVC SDK it downloads, NSIS builds the setup.exe.
# Trixie: the NSIS 3.08 of bookworm lacks the Win\RestartManager.nsh header that the Tauri installer script includes.
FROM ${REGISTRY}/rust:1-trixie
ARG CARGO_XWIN_VERSION=0.23.1
RUN apt-get update \
    && apt-get install -y --no-install-recommends clang lld llvm nsis \
    && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-pc-windows-msvc \
    && curl -fsSL "https://github.com/rust-cross/cargo-xwin/releases/download/v${CARGO_XWIN_VERSION}/cargo-xwin-v${CARGO_XWIN_VERSION}.x86_64-unknown-linux-musl.tar.gz" \
        | tar -xz -C /usr/local/cargo/bin cargo-xwin
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack
RUN mkdir -p /app/node_modules /cargo-target /opt/corepack /usr/local/cargo/registry /xwin-cache \
    && chmod -R a+rwX /app /cargo-target /opt/corepack /usr/local/cargo /xwin-cache
WORKDIR /app
ENV CARGO_TARGET_DIR=/cargo-target HOME=/tmp COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    XWIN_CACHE_DIR=/xwin-cache
