# Tests run inside containers; `make dev` runs on the host because it needs the desktop session.
.DEFAULT_GOAL := help
.PHONY: help dev test dev-image

export UID := $(shell id -u)
export GID := $(shell id -g)

COMPOSE := docker compose
RUN := $(COMPOSE) run --rm dev
PNPM := corepack pnpm

help: ## List the targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

dev: ## Run the desktop app on the host with hot reload
	$(PNPM) install --frozen-lockfile
	$(PNPM) tauri dev

# An existing node_modules mount point keeps Docker from creating a root-owned one on the host.
test: dev-image ## Run the Rust and frontend tests
	@mkdir -p node_modules
	$(RUN) sh -c '$(PNPM) install --frozen-lockfile && $(PNPM) test && cargo test --workspace --locked'

# compose run reuses an existing image, so a Dockerfile change would otherwise go untested.
dev-image:
	$(COMPOSE) build dev
