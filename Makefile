# Build, lint and tests run inside containers; `make dev` and `make cluster` run on the host (desktop session, host Docker).
.DEFAULT_GOAL := help
.PHONY: help dev icons storybook test it e2e eso argo-cd promql vendor-update lint secrets fmt fmt-check licences ci dev-image cluster cert-manager traefik cluster-delete soak bench bench-check release-notes release-linux release-windows release-macos updater-key workflows

# Settings of this checkout only, such as a registry mirror: see README.md, Registry mirror.
-include local.mk

ifneq ($(OS),Windows_NT)
export UID := $(shell id -u)
export GID := $(shell id -g)
# The dev image installs the browser build that this Playwright version drives.
export PLAYWRIGHT_VERSION := $(shell sed -n 's/.*"playwright": "\(.*\)".*/\1/p' package.json)
endif

COMPOSE := docker compose
RUN := $(COMPOSE) run --rm dev
PNPM := corepack pnpm
INSTALL := $(PNPM) install --frozen-lockfile
# Override per checkout (`make ci CLUSTER=binnacle-11`) so parallel worktrees do not share one cluster.
CLUSTER ?= binnacle
BENCH_CLUSTER ?= binnacle-bench
GIT_COMMON_DIR := $(abspath $(shell git rev-parse --git-common-dir))
E2E_KUBECONFIG := target/e2e/kubeconfig
E2E_READONLY_KUBECONFIG := target/e2e/kubeconfig-readonly
E2E_ARGOCD_TOKEN := target/e2e/argocd-token
# The e2e files `make e2e` runs, a glob node --test expands, such as E2E_FILES=e2e/edit.e2e.mjs for one.
E2E_FILES ?= e2e/*.e2e.mjs
IT_KUBECONFIG := target/it/kubeconfig
# The release version comes from the nearest `v*` tag; CI passes the pushed tag as `VERSION=`.
VERSION ?= $(patsubst v%,%,$(shell git describe --tags --match 'v[0-9]*' 2>/dev/null || echo v0.0.0))
RELEASE_DIR := target/release-linux
WINDOWS_RELEASE_DIR := target/release-windows
MACOS_RELEASE_DIR := target/release-macos

help: ## List the targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

dev: ## Run the desktop app on the host with hot reload
	$(INSTALL)
	$(PNPM) tauri dev --config src-tauri/tauri.dev.conf.json

icons: dev-image ## Render the app icons, and their dev variant, from the SVG masters in src-tauri/icons/source
	@mkdir -p node_modules
	$(RUN) sh -c '$(INSTALL) && scripts/icons.sh'

storybook: dev-image ## Run Storybook on http://localhost:6006
	@mkdir -p node_modules
	$(COMPOSE) run --rm -p 127.0.0.1:6006:6006 dev sh -c '$(INSTALL) && $(PNPM) exec storybook dev --port 6006 --host 0.0.0.0 --no-open'

# An existing node_modules mount point keeps Docker from creating a root-owned one on the host.
test: dev-image ## Run the Rust and frontend tests, and the Storybook interaction and accessibility tests
	@mkdir -p node_modules
	$(RUN) sh -c '$(INSTALL) && $(PNPM) test && cargo test --workspace --locked'

# The tests get a kubeconfig with only the k3d cluster, at 127.0.0.1: the API port k3d publishes on the Docker host,
# local or docker-in-docker, where k3d may name another host. Add more with `#[ignore]` tests in crates/binnacle-kube/tests.
# The kwok controller runs the fake pods of the log stream cap test, on a node the test adds.
it: dev-image cluster eso cert-manager argo-cd promql traefik ## Run the Rust integration tests against the k3d cluster
	@mkdir -p $(dir $(IT_KUBECONFIG))
	CLUSTER=$(CLUSTER) scripts/bench/run.sh kwok_controller
	(umask 077 && k3d kubeconfig get $(CLUSTER) | sed 's#server: https://[^:]*:#server: https://127.0.0.1:#' > $(IT_KUBECONFIG))
	$(COMPOSE) run --rm -v $(CURDIR)/$(IT_KUBECONFIG):/kubeconfig:ro -e BINNACLE_IT_KUBECONFIG=/kubeconfig it \
		cargo test -p binnacle-kube --locked --test '*' -- --ignored

# The app under test gets a kubeconfig with only the k3d cluster, so it never sees the host one. It reaches the API
# through the Docker host gateway, a name the server certificate lacks, so TLS checks the name localhost instead.
# The kubectl inside the k3d node installs the test CRD, the unhealthy and the crash-looping pods, the pods to delete,
# the objects of the kind details, the logging pods, the deployment to edit, the pod to open shells in, the service to forward with its Ingress, an object as
# Helm labels it, the Secret to reveal, the ESO chains, a Secret an ExternalSecret owns and the self-signed Certificate
# to renew, the Argo CD Applications to list, with the cluster's own admin credentials. The Application whose diff the
# app reads is synced, then its ConfigMap changed; Argo CD gives the token of its admin for it, asked from the
# chart repository pod, as kubectl create --raw sends no JSON content type. The app keeps that token
# in the Secret Service of a GNOME keyring that a D-Bus session of the test run holds.
# The Job is created from the CronJob, so the CronJob owns it. The read-only user gets a kubeconfig of its own: the
# e2e one with its token in place of the admin certificate, and its names suffixed with -readonly.
# Plain cargo builds the app: tauri-cli starts an inotify watcher, which fails on runners whose inotify instances run out.
e2e: dev-image cluster eso cert-manager argo-cd promql ## Run the end-to-end tests on the built app against the k3d cluster
	@mkdir -p node_modules $(dir $(E2E_KUBECONFIG))
	(umask 077 && k3d kubeconfig get $(CLUSTER) \
		| sed -e 's#server: https://[^:]*:#server: https://host.docker.internal:#' -e '/server: /a\    tls-server-name: localhost' > $(E2E_KUBECONFIG))
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/widget-crd.yaml
	timeout 60 sh -c 'until docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for condition=established crd/widgets.e2e.binnacle.dev --timeout=10s; do sleep 1; done'
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/unhealthy-pod.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for=jsonpath='{.status.containerStatuses[0].state.waiting.reason}'=InvalidImageName pod/e2e-unhealthy
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/crashloop-pod.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/delete-pod.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/badge-pod.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for=jsonpath='{.status.containerStatuses[0].state.waiting.reason}'=InvalidImageName pod/e2e-badge-gone
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/kind-details.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl create job e2e-cron-manual --from=cronjob/e2e-cron --dry-run=client -o yaml \
		| docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f -
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/logger.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl rollout status deploy/e2e-logger --timeout=180s
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/edit-deployment.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/shell-pod.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for=condition=Ready pod/e2e-shell --timeout=180s
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/scale-deployment.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl scale deploy/e2e-scale-me --replicas=1
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/forward.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl rollout status deploy/e2e-forward --timeout=180s
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/provenance.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl label --overwrite --field-manager=e2e-operator configmap e2e-provenance-guess e2e.binnacle.dev/written-by=e2e-operator
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/secret.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/external-secrets.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/managed-secret.yaml
	uid=$$(docker exec k3d-$(CLUSTER)-server-0 kubectl get externalsecret e2e-eso-db -o jsonpath='{.metadata.uid}') \
		&& docker exec k3d-$(CLUSTER)-server-0 kubectl patch secret e2e-eso-db --type merge -p \
		'{"metadata":{"ownerReferences":[{"apiVersion":"external-secrets.io/v1","kind":"ExternalSecret","name":"e2e-eso-db","uid":"'$$uid'","controller":true}]}}'
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/certificate.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for=condition=Ready certificate/e2e-cert --timeout=120s
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/argo-applications.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/argo-diff.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n argocd wait --for=jsonpath='{.status.operationState.phase}'=Succeeded application/e2e-argo-diff --timeout=180s
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n e2e-argo-diff patch configmap e2e-config --type merge -p '{"data":{"greeting":"drifted"}}'
	(umask 077 && docker exec k3d-$(CLUSTER)-server-0 kubectl -n argocd get secret argocd-initial-admin-secret \
		-o go-template='{"username":"admin","password":"{{.data.password | base64decode}}"}' \
		| docker exec -i k3d-$(CLUSTER)-server-0 kubectl -n argocd exec -i deploy/e2e-charts -- wget -qO- \
			--header 'Content-Type: application/json' --post-file /dev/stdin http://argocd-server/api/v1/session \
		| sed -n 's/.*"token":"\([^"]*\)".*/\1/p' > $(E2E_ARGOCD_TOKEN) && test -s $(E2E_ARGOCD_TOKEN))
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/readonly-user.yaml
	(umask 077 && token=$$(docker exec k3d-$(CLUSTER)-server-0 kubectl create token binnacle-e2e-readonly --duration=2h) \
		&& grep -v client-key-data $(E2E_KUBECONFIG) \
		| sed -e "s#client-certificate-data: .*#token: $$token#" -e 's#k3d-$(CLUSTER)#k3d-$(CLUSTER)-readonly#g' > $(E2E_READONLY_KUBECONFIG))
	$(COMPOSE) run --rm -v $(CURDIR)/$(E2E_KUBECONFIG):/kubeconfig:ro -e KUBECONFIG=/kubeconfig \
		-v $(CURDIR)/$(E2E_READONLY_KUBECONFIG):/kubeconfig-readonly:ro -e E2E_READONLY_KUBECONFIG=/kubeconfig-readonly \
		-v $(CURDIR)/$(E2E_ARGOCD_TOKEN):/argocd-token:ro -e E2E_ARGOCD_TOKEN=/argocd-token -e E2E_CONTEXT=k3d-$(CLUSTER) -e BINNACLE_APP=/cargo-target/debug/binnacle e2e \
		sh -c '$(INSTALL) && $(PNPM) build && cargo build -p binnacle --locked --features tauri/custom-protocol \
		&& echo "e2e:x:$$(id -u):$$(id -g)::/tmp:/bin/sh" >> /etc/passwd && xvfb-run -a dbus-run-session -- sh -ec "printf e2e | gnome-keyring-daemon --unlock --components=secrets >/dev/null; node --test --test-concurrency=1 --test-force-exit \"$(E2E_FILES)\""'

# A view left open for MINUTES on the built app, with the memory of the web process and of the app printed every 30 s
# (#94). VIEW is logs, pods, overview, metrics, shell or idle. For pods, a deployment scales between 1 and 8 replicas
# meanwhile; the busy logger is deleted after. A core limit of 0 keeps apport from writing a crashed web process to the
# root disk: its core holds the whole address space, several GB. DEV=1 serves the frontend from the Vite dev server, as
# `make dev` does. Not part of `make ci`.
VIEW ?= logs
MINUTES ?= 20
SOAK_BUILD = $(if $(DEV),($(PNPM) dev >/dev/null 2>&1 &) && cargo build -p binnacle --locked,$(PNPM) build && cargo build -p binnacle --locked --features tauri/custom-protocol)
soak: dev-image cluster ## Leave one VIEW of the app open for MINUTES on the k3d cluster and print its memory over time
	@mkdir -p node_modules $(dir $(E2E_KUBECONFIG))
	(umask 077 && k3d kubeconfig get $(CLUSTER) \
		| sed -e 's#server: https://[^:]*:#server: https://host.docker.internal:#' -e '/server: /a\    tls-server-name: localhost' > $(E2E_KUBECONFIG))
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/soak-logger.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/scale-deployment.yaml
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/shell-pod.yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl rollout status deploy/e2e-soak-logger --timeout=180s
	docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for=condition=Ready pod/e2e-shell --timeout=180s
	churn=; if [ "$(VIEW)" = pods ]; then \
		( while :; do for n in 8 1; do docker exec k3d-$(CLUSTER)-server-0 kubectl scale deploy/e2e-scale-me --replicas=$$n >/dev/null; sleep 20; done; done ) & churn=$$!; \
	fi; \
	$(COMPOSE) run --rm -v $(CURDIR)/$(E2E_KUBECONFIG):/kubeconfig:ro -e KUBECONFIG=/kubeconfig -e BINNACLE_APP=/cargo-target/debug/binnacle \
		-e VIEW=$(VIEW) -e MINUTES=$(MINUTES) e2e \
		sh -c 'ulimit -c 0 && $(INSTALL) && $(SOAK_BUILD) \
		&& echo "e2e:x:$$(id -u):$$(id -g)::/tmp:/bin/sh" >> /etc/passwd && xvfb-run -a dbus-run-session -- sh -ec "printf e2e | gnome-keyring-daemon --unlock --components=secrets >/dev/null; node e2e/soak.mjs"'; \
	status=$$?; [ -z "$$churn" ] || kill $$churn; docker exec k3d-$(CLUSTER)-server-0 kubectl scale deploy/e2e-scale-me --replicas=1 >/dev/null; \
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl delete -f - < e2e/fixtures/soak-logger.yaml >/dev/null; exit $$status

# External Secrets Operator from its release manifest, which installs into `default`: moved to a namespace of its own,
# so its pods and Secrets stay out of the e2e objects there. Skipped once the cluster runs this version. The webhook
# must serve before the e2e fixtures create stores.
ESO_VERSION := v2.14.0
eso: cluster
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n external-secrets get deploy external-secrets \
		-o jsonpath='{.spec.template.spec.containers[0].image}' 2>/dev/null | grep -q ':$(ESO_VERSION)$$' \
	|| { docker exec k3d-$(CLUSTER)-server-0 kubectl create namespace external-secrets --dry-run=client -o yaml \
		| docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - \
	&& sed -e 's/namespace: default$$/namespace: external-secrets/' -e 's/-namespace=default$$/-namespace=external-secrets/' \
			-e 's/webhook\.default\.svc/webhook.external-secrets.svc/' $(VENDOR)/external-secrets-$(ESO_VERSION).yaml \
		| docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply --server-side --force-conflicts -f - >/dev/null; }
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n external-secrets rollout status deploy/external-secrets-webhook --timeout=180s
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n external-secrets rollout status deploy/external-secrets --timeout=180s

lint: dev-image secrets workflows ## Run clippy with warnings as errors, the TypeScript check, the case-only file name check, the secret scan and the workflow check
	scripts/check-case-collisions.sh
	@mkdir -p node_modules
	$(RUN) sh -c '$(INSTALL) && $(PNPM) exec tsc --noEmit && cargo clippy --workspace --all-targets --locked -- -D warnings'

# In a git worktree, .git is a file that points into the main checkout's .git, so gitleaks needs that directory mounted
# at the same path too.
secrets: ## Fail on a secret anywhere in the git history
	docker run --rm --user $(UID):$(GID) -v "$(CURDIR):$(CURDIR):ro" -v "$(GIT_COMMON_DIR):$(GIT_COMMON_DIR):ro" \
		zricethezav/gitleaks:v8.21.2 git "$(CURDIR)" --redact --no-banner

workflows: ## Check the GitHub Actions workflows
	docker run --rm --user $(UID):$(GID) -v "$(CURDIR):/repo:ro" --workdir /repo rhysd/actionlint:1.7.12 -color

fmt: ## Format the Rust code
	$(RUN) cargo fmt --all

fmt-check:
	$(RUN) cargo fmt --all -- --check

licences: dev-image ## Fail on a dependency whose licence is not in the allowlist
	@mkdir -p node_modules
	$(RUN) sh -c 'cargo deny check && $(INSTALL) && $(PNPM) licenses list --json --prod | node scripts/check-licences.mjs'

ci: dev-image fmt-check lint licences test it e2e ## Run what CI runs: fmt check, lint, licences, test, integration tests, e2e

# compose run reuses an existing image, so a Dockerfile change would otherwise go untested.
dev-image:
	$(COMPOSE) build dev

# The cluster runs on the host Docker. Not switching the current context keeps kubectl off it unless asked: `--context k3d-binnacle`.
# The kubelet's default eviction thresholds are percentages, so a large, nearly full Docker disk taints the node with disk
# pressure and no pod schedules. Absolute floors keep a test cluster usable while a few GiB stay free.
K3D_EVICTION := --k3s-arg '--kubelet-arg=eviction-hard=imagefs.available<2Gi,nodefs.available<2Gi@server:*'
# A k3s registries file, such as a pull-through mirror set in local.mk; none by default.
K3D_REGISTRY_CONFIG ?=
K3D_REGISTRIES := $(if $(K3D_REGISTRY_CONFIG),--registry-config $(K3D_REGISTRY_CONFIG))
# More `k3d cluster create` flags, set in local.mk, such as the ones rootless podman needs; none by default.
K3D_EXTRA ?=
# k3d waits forever by default for a k3s server that never gets ready: fail after a bounded wait and show why.
# k3s can also stop at startup (an RBAC bootstrap race) while its container stays Up, so a cluster is kept only once
# its API server answers; one that does not is created again, at most twice.
cluster: ## Create the local k3d cluster if it does not exist, or again if its API server does not answer
	answers() { for attempt in $$(seq 60); do docker exec k3d-$(CLUSTER)-server-0 kubectl get --raw /readyz --request-timeout=5s >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }; \
	k3d cluster list $(CLUSTER) >/dev/null 2>&1 && { answers && exit 0; echo 'the API server of $(CLUSTER) did not answer within 120 s: creating it again' >&2; k3d cluster delete $(CLUSTER); }; \
	for attempt in 1 2; do \
		k3d cluster create $(CLUSTER) --timeout 5m --no-rollback --kubeconfig-update-default=false --kubeconfig-switch-context=false $(K3D_EVICTION) $(K3D_REGISTRIES) $(K3D_EXTRA) && answers && exit 0; \
		docker logs --tail 200 k3d-$(CLUSTER)-server-0; k3d cluster delete $(CLUSTER); \
	done; exit 1

# cert-manager for the tests of its integration, from its stored official static manifest.
# Applied only when the cluster runs another version. The webhook serves only once its CA is injected, after the
# deployments are available, so a server-side dry run of an Issuer waits for it.
CERT_MANAGER_VERSION := v1.21.3
CERT_MANAGER_PROBE := {"apiVersion":"cert-manager.io/v1","kind":"Issuer","metadata":{"name":"probe","namespace":"default"},"spec":{"selfSigned":{}}}
cert-manager: cluster
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n cert-manager get deploy cert-manager -o jsonpath='{.spec.template.spec.containers[0].image}' 2>/dev/null \
		| grep -q ':$(CERT_MANAGER_VERSION)$$' \
		|| docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < $(VENDOR)/cert-manager-$(CERT_MANAGER_VERSION).yaml
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n cert-manager wait --for=condition=Available deploy --all --timeout=300s
	for attempt in $$(seq 60); do \
		echo '$(CERT_MANAGER_PROBE)' | docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply --dry-run=server -f - >/dev/null 2>&1 && exit 0; \
		sleep 2; \
	done; echo 'the cert-manager webhook did not answer within 120 s' >&2; exit 1

# Argo CD from its stored official manifest at a release tag, without Dex, notifications and the ApplicationSet
# controller, which the tests need not. Its controller reconciles only the Applications in `argocd`, so the e2e
# Applications elsewhere keep the status the fixtures write. e2e/fixtures/argo-cd.yaml goes first: the settings the
# pods read at start, and the Helm chart repository the Applications deploy from. Server-side, as the CRDs are too
# large for the last-applied annotation; the install applies as a field manager of its own, so its ConfigMaps, which
# carry no data, do not remove the keys the settings set. The install is skipped once argocd-server runs this version.
ARGO_CD_VERSION := v3.6.2
ARGO_CD_SKIPPED := argocd-dex-server,argocd-notifications-controller,argocd-applicationset-controller
argo-cd: cluster
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply --server-side --force-conflicts -f - < e2e/fixtures/argo-cd.yaml >/dev/null
	docker exec k3d-$(CLUSTER)-server-0 kubectl -n argocd get deploy argocd-server -o jsonpath='{.spec.template.spec.containers[0].image}' 2>/dev/null \
		| grep -q ':$(ARGO_CD_VERSION)$$' \
	|| docker exec -i k3d-$(CLUSTER)-server-0 kubectl -n argocd apply --server-side --force-conflicts --field-manager=argo-cd-install \
		-l 'app.kubernetes.io/name notin ($(ARGO_CD_SKIPPED))' -f - < $(VENDOR)/argo-cd-$(ARGO_CD_VERSION).yaml >/dev/null
	for workload in deploy/argocd-redis deploy/argocd-repo-server deploy/argocd-server statefulset/argocd-application-controller deploy/e2e-charts; do \
		docker exec k3d-$(CLUSTER)-server-0 kubectl -n argocd rollout status $$workload --timeout=300s || exit 1; \
	done

# k3s ships Traefik, so no manifest is stored: its CRDs come from a Helm job that may still run on a new cluster.
traefik: cluster
	for attempt in $$(seq 90); do \
		docker exec k3d-$(CLUSTER)-server-0 kubectl get crd ingressroutes.traefik.io >/dev/null 2>&1 && break; \
		sleep 2; \
	done
	timeout 60 sh -c 'until docker exec k3d-$(CLUSTER)-server-0 kubectl wait --for condition=established crd/ingressroutes.traefik.io --timeout=10s; do sleep 1; done'

# A Prometheus and a VictoriaMetrics single for the tests of the PromQL source detection, queries and query packs,
# with the exporters they scrape. kube-state-metrics comes from its stored example manifest, moved to `monitoring`.
KUBE_STATE_METRICS_VERSION := v2.20.0
promql: cluster
	docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f - < e2e/fixtures/promql.yaml
	sed 's/namespace: kube-system$$/namespace: monitoring/' $(VENDOR)/kube-state-metrics-$(KUBE_STATE_METRICS_VERSION).yaml \
		| docker exec -i k3d-$(CLUSTER)-server-0 kubectl apply -f -
	for workload in deploy/prometheus deploy/victoria-metrics deploy/kube-state-metrics daemonset/node-exporter; do \
		docker exec k3d-$(CLUSTER)-server-0 kubectl -n monitoring rollout status $$workload --timeout=180s || exit 1; \
	done

# The test manifests are stored in the repository, so a new test cluster needs no github.com. Each file names its
# version and starts with its source URL; this target replaces them with the versions set above.
VENDOR := e2e/vendor
# scripts/bench/run.sh reads it to find the stored kwok manifests.
export KWOK_VERSION := v0.8.0
vendor-update: ## Download the test manifests of the versions set in the Makefile into e2e/vendor
	rm -f $(VENDOR)/kwok-*.yaml $(VENDOR)/external-secrets-*.yaml $(VENDOR)/cert-manager-*.yaml $(VENDOR)/argo-cd-*.yaml \
		$(VENDOR)/kube-state-metrics-*.yaml
	set -e; vendor() { out=$$1; shift; for url; do [ "$$url" = "$$1" ] || echo ---; echo "# Source: $$url"; curl -fsSL "$$url"; done > $(VENDOR)/$$out; }; \
	vendor kwok-$(KWOK_VERSION).yaml https://github.com/kubernetes-sigs/kwok/releases/download/$(KWOK_VERSION)/kwok.yaml; \
	vendor kwok-stage-fast-$(KWOK_VERSION).yaml https://github.com/kubernetes-sigs/kwok/releases/download/$(KWOK_VERSION)/stage-fast.yaml; \
	vendor external-secrets-$(ESO_VERSION).yaml https://github.com/external-secrets/external-secrets/releases/download/$(ESO_VERSION)/external-secrets.yaml; \
	vendor cert-manager-$(CERT_MANAGER_VERSION).yaml https://github.com/cert-manager/cert-manager/releases/download/$(CERT_MANAGER_VERSION)/cert-manager.yaml; \
	vendor argo-cd-$(ARGO_CD_VERSION).yaml https://raw.githubusercontent.com/argoproj/argo-cd/$(ARGO_CD_VERSION)/manifests/install.yaml; \
	ksm=https://raw.githubusercontent.com/kubernetes/kube-state-metrics/$(KUBE_STATE_METRICS_VERSION)/examples/standard; \
	vendor kube-state-metrics-$(KUBE_STATE_METRICS_VERSION).yaml $$ksm/service-account.yaml $$ksm/cluster-role.yaml \
		$$ksm/cluster-role-binding.yaml $$ksm/deployment.yaml $$ksm/service.yaml

cluster-delete: ## Delete the local k3d cluster
	k3d cluster delete $(CLUSTER)

# A cluster of its own keeps the benchmarks off the cluster that tests use; delete it with
# `make cluster-delete CLUSTER=$(BENCH_CLUSTER)`.
bench: dev-image ## Run the benchmark scenarios on the k3d cluster $(BENCH_CLUSTER) and write target/bench/results.json
	CLUSTER=$(BENCH_CLUSTER) scripts/bench/run.sh

bench-check: bench ## Run the benchmarks, print them against scripts/bench/baseline.json, and fail when a gating one regresses
	$(RUN) node scripts/bench/check.mjs scripts/bench/baseline.json target/bench/results.json target/bench/summary.md

# Installed apps update from the release bundles, so a release never ships them unsigned: see docs/maintainer/updates.md.
updater-key:
	@test -n "$$TAURI_SIGNING_PRIVATE_KEY" || { echo 'TAURI_SIGNING_PRIVATE_KEY is not set: the release bundles need the updater signing key' >&2; exit 1; }
	@! grep -q '"pubkey": ""' src-tauri/tauri.conf.json || { echo 'plugins.updater.pubkey in src-tauri/tauri.conf.json is empty: set the updater public key' >&2; exit 1; }

# The release builds bundle the notes of every GitHub release, the one they build included, for the app to show
# offline. On the host, as the release builds run there; GITHUB_TOKEN, when set, raises the API rate limit.
release-notes: ## Write the notes of every GitHub release to src/changelog/releases.json
	node scripts/release-notes.mjs

# Runs on the host like `make dev`: the bundles link against the system WebKitGTK. The version overrides the one in
# tauri.conf.json, which sets the app version and the bundle names; Cargo keeps its own.
release-linux: updater-key release-notes ## Build the Linux AppImage and .deb on the host, with SHA-256 checksums, into target/release-linux
	$(INSTALL)
	$(PNPM) tauri build --bundles appimage,deb --config '{"version":"$(VERSION)"}'
	rm -rf $(RELEASE_DIR) && mkdir -p $(RELEASE_DIR)
	cp target/release/bundle/appimage/Binnacle_$(VERSION)_*.AppImage target/release/bundle/appimage/Binnacle_$(VERSION)_*.AppImage.sig \
		target/release/bundle/deb/Binnacle_$(VERSION)_*.deb $(RELEASE_DIR)/
	cd $(RELEASE_DIR) && sha256sum * > SHA256SUMS-linux

# Cross-compiles from Linux in Docker: cargo-xwin links against the MSVC SDK it keeps in the xwin-cache volume. Unsigned.
release-windows: updater-key release-notes ## Build the Windows NSIS installer in Docker, with its SHA-256 checksum, into target/release-windows
	@mkdir -p node_modules
	$(COMPOSE) build windows
	$(COMPOSE) run --rm windows sh -c '$(INSTALL) \
		&& $(PNPM) tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis --config "{\"version\":\"$(VERSION)\"}" \
		&& rm -rf $(WINDOWS_RELEASE_DIR) && mkdir -p $(WINDOWS_RELEASE_DIR) \
		&& cp /cargo-target/x86_64-pc-windows-msvc/release/bundle/nsis/Binnacle_$(VERSION)_*-setup.exe \
			/cargo-target/x86_64-pc-windows-msvc/release/bundle/nsis/Binnacle_$(VERSION)_*-setup.exe.sig $(WINDOWS_RELEASE_DIR)/ \
		&& cd $(WINDOWS_RELEASE_DIR) && sha256sum * > SHA256SUMS-windows'

# Runs on a Mac host like release-linux: an unsigned universal build, for Apple Silicon and Intel.
# The updater replaces the .app from its archive, which the bundler names without a version: renamed, it stays apart
# from the archives of other releases.
release-macos: updater-key release-notes ## Build the unsigned universal macOS .dmg on a Mac host, with its SHA-256 checksum, into target/release-macos
	rustup target add aarch64-apple-darwin x86_64-apple-darwin
	$(INSTALL)
	$(PNPM) tauri build --target universal-apple-darwin --bundles app,dmg --config '{"version":"$(VERSION)"}'
	rm -rf $(MACOS_RELEASE_DIR) && mkdir -p $(MACOS_RELEASE_DIR)
	cp target/universal-apple-darwin/release/bundle/dmg/Binnacle_$(VERSION)_universal.dmg $(MACOS_RELEASE_DIR)/
	cp target/universal-apple-darwin/release/bundle/macos/Binnacle.app.tar.gz $(MACOS_RELEASE_DIR)/Binnacle_$(VERSION)_universal.app.tar.gz
	cp target/universal-apple-darwin/release/bundle/macos/Binnacle.app.tar.gz.sig $(MACOS_RELEASE_DIR)/Binnacle_$(VERSION)_universal.app.tar.gz.sig
	cd $(MACOS_RELEASE_DIR) && shasum -a 256 * > SHA256SUMS-macos
