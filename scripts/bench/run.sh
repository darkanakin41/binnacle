#!/usr/bin/env bash
# Runs the benchmark scenarios on a dedicated k3d cluster with kwok fake pods, then writes target/bench/results.json.
# Steps run in order; pass step names to run only those, e.g. `scripts/bench/run.sh core`.
set -euo pipefail

CLUSTER=${CLUSTER:-binnacle-bench}
OUT=target/bench
# The core bench runs in the dev image on the host network, so it reaches the API port k3d publishes on the Docker host.
BENCH="docker compose run --rm -T bench cargo run --quiet --release --locked -p binnacle-kube --example table_bench --"

# kubectl from the server container works the same on a desktop and in docker-in-docker CI, and never reads ~/.kube.
kubectl() { docker exec -i "k3d-$CLUSTER-server-0" kubectl "$@"; }

cluster() {
  k3d cluster list "$CLUSTER" >/dev/null 2>&1 && return
  # The default SQLite store locks under 50,000 writes, and the default client QPS (20) takes minutes for 6,000 pods.
  # etcd without fsync is fine for a throwaway cluster.
  k3d cluster create "$CLUSTER" --kubeconfig-update-default=false --kubeconfig-switch-context=false --no-lb --wait --timeout 5m \
    --k3s-arg '--cluster-init@server:0' --k3s-arg '--etcd-arg=unsafe-no-fsync=true@server:0' \
    --k3s-arg '--disable=traefik,servicelb,metrics-server@server:0' \
    --k3s-arg '--kube-controller-manager-arg=kube-api-qps=1000@server:0' \
    --k3s-arg '--kube-controller-manager-arg=kube-api-burst=2000@server:0' \
    --k3s-arg '--kube-scheduler-arg=kube-api-qps=1000@server:0' \
    --k3s-arg '--kube-scheduler-arg=kube-api-burst=2000@server:0' \
    --k3s-arg '--kubelet-arg=eviction-hard=imagefs.available<2Gi,nodefs.available<2Gi@server:*'
}

# The kwok controller alone, for tests that add fake nodes of their own (`make it`).
kwok_controller() {
  kubectl apply -f - <"e2e/vendor/kwok-${KWOK_VERSION:?set by the Makefile}.yaml" >/dev/null
  # The kubectl function does not reach the child shell, so it names the server container itself.
  timeout 60 sh -c "until docker exec k3d-$CLUSTER-server-0 kubectl wait --for condition=established crd/stages.kwok.x-k8s.io --timeout=10s; do sleep 1; done"
  kubectl apply -f - <"e2e/vendor/kwok-stage-fast-$KWOK_VERSION.yaml" >/dev/null
  kubectl -n kube-system rollout status deploy/kwok-controller --timeout=180s
}

kwok() {
  kwok_controller
  kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Node
metadata:
  name: kwok-node-0
  annotations: { node.alpha.kubernetes.io/ttl: "0", kwok.x-k8s.io/node: fake }
  labels: { type: kwok }
spec:
  taints: [{ key: kwok.x-k8s.io/node, value: fake, effect: NoSchedule }]
status:
  allocatable: { cpu: "1000", memory: 4Ti, pods: "20000" }
  capacity: { cpu: "1000", memory: 4Ti, pods: "20000" }
EOF
}

# deployment <namespace> <replicas>: fake pods that kwok marks Running on the fake node, with limits as the CPU and Memory
# columns compare their use to.
deployment() {
  kubectl create namespace "$1" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl apply -f - <<EOF
apiVersion: apps/v1
kind: Deployment
metadata: { name: fake, namespace: $1 }
spec:
  replicas: $2
  selector: { matchLabels: { app: fake } }
  template:
    metadata: { labels: { app: fake } }
    spec:
      nodeSelector: { type: kwok }
      tolerations: [{ key: kwok.x-k8s.io/node, operator: Exists, effect: NoSchedule }]
      containers: [{ name: fake, image: fake, resources: { limits: { cpu: 100m, memory: 64Mi } } }]
EOF
  kubectl -n "$1" rollout status deploy/fake --timeout=600s
}

# The pod list by owner: 800 Deployment pods, 86 StatefulSet pods and 600 Job pods kwok completes, 1,486 in all.
grouped() {
  deployment bench-grouped 800
  kubectl apply -f - <<'EOF'
apiVersion: apps/v1
kind: StatefulSet
metadata: { name: queue, namespace: bench-grouped }
spec:
  replicas: 86
  podManagementPolicy: Parallel
  serviceName: queue
  selector: { matchLabels: { app: queue } }
  template:
    metadata: { labels: { app: queue } }
    spec:
      nodeSelector: { type: kwok }
      tolerations: [{ key: kwok.x-k8s.io/node, operator: Exists, effect: NoSchedule }]
      containers: [{ name: fake, image: fake }]
---
apiVersion: batch/v1
kind: Job
metadata: { name: thumbnails, namespace: bench-grouped }
spec:
  completions: 600
  parallelism: 600
  template:
    spec:
      restartPolicy: Never
      nodeSelector: { type: kwok }
      tolerations: [{ key: kwok.x-k8s.io/node, operator: Exists, effect: NoSchedule }]
      containers: [{ name: fake, image: fake }]
EOF
  kubectl -n bench-grouped rollout status sts/queue --timeout=600s
  kubectl -n bench-grouped wait --for=condition=complete job/thumbnails --timeout=600s
}

scenarios() {
  deployment bench-rollout 1000
  deployment bench-5k 5000
  grouped
  # 50 namespaces x 1,000 ConfigMaps; kwok is not needed for objects without a node.
  local pids=()
  for ns in $(seq -f 'bench-objects-%02g' 1 50); do
    # 1,000 plus the kube-root-ca.crt ConfigMap every namespace gets.
    (($(kubectl -n "$ns" get configmaps --no-headers 2>/dev/null | wc -l) > 1000)) && continue
    {
      echo "{\"apiVersion\":\"v1\",\"kind\":\"Namespace\",\"metadata\":{\"name\":\"$ns\"}}"
      for i in $(seq 1 1000); do
        echo "{\"apiVersion\":\"v1\",\"kind\":\"ConfigMap\",\"metadata\":{\"name\":\"cm-$i\",\"namespace\":\"$ns\"},\"data\":{\"key\":\"value-$i\"}}"
      done
    } | kubectl apply --server-side -f - >/dev/null &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
}

core() {
  mkdir -p "$OUT"
  # 127.0.0.1 is the published API port on the Docker host, local or docker-in-docker; k3d may name another host.
  local port=$(docker port "k3d-$CLUSTER-server-0" 6443/tcp | head -1 | cut -d: -f2)
  (umask 077 && k3d kubeconfig get "$CLUSTER" | sed "s#server: .*#server: https://127.0.0.1:$port#" >"$OUT/kubeconfig")
  $BENCH /api/v1/namespaces/bench-5k/pods >"$OUT/pods-5000.json"
  $BENCH /api/v1/configmaps >"$OUT/objects-50k.json"
  $BENCH /api/v1/namespaces/bench-grouped/pods --grouped >"$OUT/pods-grouped.json"
  # The bench lists, prints `watching` on stderr, then counts watch events until the rollout has been quiet for 15 s;
  # a 5 s wait once ended the watch after 553 of the 6,000 events of a rollout on a loaded host.
  $BENCH /api/v1/namespaces/bench-rollout/pods --watch-until-idle 15 >"$OUT/rollout.json" 2>"$OUT/rollout.log" &
  local pid=$!
  until grep -q watching "$OUT/rollout.log"; do
    kill -0 "$pid" || { cat "$OUT/rollout.log"; return 1; }
    sleep 0.2
  done
  kubectl -n bench-rollout rollout restart deploy/fake
  kubectl -n bench-rollout rollout status deploy/fake --timeout=600s
  wait "$pid"
}

# Views open and close through the watch manager; no watch may stay open on the server after the linger time.
watches() {
  docker compose run --rm -T bench cargo run --quiet --release --locked -p binnacle-kube --example watch_bench >"$OUT/watches.json"
}

# Two views of one pod list through the watch manager, fed by a local process that plays the API server.
views() {
  mkdir -p "$OUT"
  for pods in 5000 50000; do
    docker compose run --rm -T bench cargo run --quiet --release --locked -p binnacle-kube --example views_bench -- "$pods" >"$OUT/views-$pods.json"
  done
}

app() {
  mkdir -p "$OUT"
  docker compose run --rm -T bench sh -c 'corepack pnpm install --frozen-lockfile && corepack pnpm build && cargo build --quiet --release --locked -p binnacle --features tauri/custom-protocol' >&2
  # The dev service has a network namespace of its own, so its Xvfb cannot collide with a display on the host.
  # The app lists the contexts of the bench kubeconfig.
  docker compose run --rm -T -e KUBECONFIG=/app/$OUT/kubeconfig dev scripts/bench/app.sh Binnacle /cargo-target/release/binnacle >"$OUT/app.json"
}

report() {
  docker compose run --rm -T dev node -e '
    const read = (name) => JSON.parse(require("fs").readFileSync(`target/bench/${name}.json`, "utf8"));
    const core = { rollout: read("rollout"), "pods-5000": read("pods-5000"), "objects-50k": read("objects-50k"), "pods-grouped": read("pods-grouped") };
    console.log(JSON.stringify({ app: read("app"), core, views: { "pods-5000": read("views-5000"), "pods-50k": read("views-50000") }, watches: read("watches") }, null, 2));
  ' >"$OUT/results.json"
  cat "$OUT/results.json"
}

for step in "${@:-cluster kwok scenarios core watches views app report}"; do
  for s in $step; do "$s"; done
done
