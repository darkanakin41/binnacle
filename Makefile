.DEFAULT_GOAL := help

PNPM := corepack pnpm
DEV_IMAGE := binnacle-dev
# The container runs as the host user, so files it writes in the source tree stay owned by that user.
# node_modules is a named volume: the container's install never touches the host one used by `make dev`.
DOCKER_RUN := docker run --rm -t --user $(shell id -u):$(shell id -g) \
	-v $(CURDIR):/src \
	-v binnacle-node-modules:/src/node_modules \
	-v binnacle-cache:/cache \
	$(DEV_IMAGE)

.PHONY: help dev test dev-image

help: ## List the available targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-12s %s\n", $$1, $$2}'

dev: ## Run the desktop app on the host with hot reload
	$(PNPM) install --frozen-lockfile
	$(PNPM) tauri dev

test: dev-image ## Run the Rust and frontend tests in Docker
	@mkdir -p node_modules # an existing mount point keeps Docker from creating a root-owned one
	$(DOCKER_RUN) sh -c '$(PNPM) install --frozen-lockfile && $(PNPM) test && cargo test --workspace --locked'

dev-image:
	docker build -q -t $(DEV_IMAGE) --build-arg UID=$(shell id -u) --build-arg GID=$(shell id -g) -f docker/dev.Dockerfile docker
