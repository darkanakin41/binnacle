ARG REGISTRY=docker.io/library

FROM ${REGISTRY}/node:24-bookworm-slim AS node

FROM ${REGISTRY}/rust:1-bookworm
ARG CARGO_DENY_VERSION=0.20.2
ARG TAURI_DRIVER_VERSION=2.1.0
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev build-essential \
        webkit2gtk-driver xvfb xauth x11-utils procps dbus gnome-keyring \
    && rm -rf /var/lib/apt/lists/*
RUN rustup component add rustfmt clippy \
    && cargo install tauri-driver --locked --version "${TAURI_DRIVER_VERSION}" \
    && curl -fsSL "https://github.com/EmbarkStudios/cargo-deny/releases/download/${CARGO_DENY_VERSION}/cargo-deny-${CARGO_DENY_VERSION}-x86_64-unknown-linux-musl.tar.gz" \
        | tar -xz --strip-components=1 -C /usr/local/bin "cargo-deny-${CARGO_DENY_VERSION}-x86_64-unknown-linux-musl/cargo-deny"
# The Helm views run this binary; the integration and e2e tests need it.
ARG HELM_VERSION=v4.3.2
ARG HELM_SHA256=d1c0278d46beab79582d7e50f5b3dc206944ba8e577cde618513fd07daa53983
RUN curl -fsSL -o /tmp/helm.tar.gz "https://get.helm.sh/helm-${HELM_VERSION}-linux-amd64.tar.gz" \
    && echo "${HELM_SHA256}  /tmp/helm.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/helm.tar.gz --strip-components=1 -C /usr/local/bin linux-amd64/helm \
    && rm /tmp/helm.tar.gz
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack
# The Storybook tests run in headless Chromium. The Makefile passes the Playwright version pinned in package.json.
ARG PLAYWRIGHT_VERSION
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN : "${PLAYWRIGHT_VERSION:?build through make}" \
    && node /usr/local/lib/node_modules/npm/bin/npx-cli.js -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm
# Dev containers run as the host user so files they write stay editable; named volumes copy these modes on creation.
RUN mkdir -p /app/node_modules /cargo-target /opt/corepack /usr/local/cargo/registry \
    && chmod -R a+rwX /app /cargo-target /opt/corepack /usr/local/cargo
# The D-Bus daemon of the e2e keyring needs the host user in /etc/passwd, which `make e2e` adds as the run starts.
RUN chmod a+w /etc/passwd
WORKDIR /app
# The target dir lives outside /app because `make dev` builds into ./target on the host with other system libraries.
ENV CARGO_TARGET_DIR=/cargo-target HOME=/tmp COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Node's fetch, which corepack downloads pnpm with, ignores HTTPS_PROXY unless this is set.
ENV NODE_USE_ENV_PROXY=1
