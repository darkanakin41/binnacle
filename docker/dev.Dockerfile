FROM node:24-bookworm-slim AS node

FROM rust:1-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack

# Fresh named volumes inherit the owner of these image dirs, so the host user can write the caches.
ARG UID=1000
ARG GID=1000
RUN mkdir -p /cache /src/node_modules && chown $UID:$GID /cache /src/node_modules

ENV HOME=/cache/home \
    CARGO_HOME=/cache/cargo \
    CARGO_TARGET_DIR=/cache/target \
    COREPACK_HOME=/cache/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /src
