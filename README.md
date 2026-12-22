# Binnacle

A fast desktop IDE for Kubernetes, built with Tauri, Rust and React.

To install a release on Windows, Linux or macOS, see [docs/user/install.md](docs/user/install.md).

## Run

Prerequisites on the host: the [Tauri prerequisites](https://tauri.app/start/prerequisites/) (Rust toolchain and system webview libraries), Node.js 24 with Corepack, and Docker. `make cluster`, `make it`, `make e2e` and `make ci` also need [k3d](https://k3d.io).

```sh
make        # list the targets
make dev    # open the app with hot reload
make storybook  # browse the components on http://localhost:6006
make test   # run the Rust, frontend and Storybook tests in Docker Compose
make it     # run the Rust integration tests in Docker against the k3d cluster
make e2e    # run the end-to-end tests in Docker against the k3d cluster
make ci     # run what CI runs: format check, lint, licences, tests, e2e
make cluster  # create a local k3d cluster, kubectl context k3d-binnacle
```

### Registry mirror

The Dockerfiles pull their base images from Docker Hub, and the k3d cluster pulls its images from their public registries. To pull them through a registry mirror, such as a Harbor proxy project, put the settings in `local.mk` at the root of the checkout. Git ignores it, and the Makefile reads it:

```make
# The registry path the Dockerfiles put before node:<tag> and rust:<tag>.
export REGISTRY := registry.example.com/docker-hub/library
# A k3s registries file for the k3d cluster.
K3D_REGISTRY_CONFIG := k3s-registries.yaml
```

`k3s-registries.yaml` (also git-ignored) sends the Docker Hub pulls of the cluster to the mirror. containerd pulls from docker.io itself when the mirror does not answer. The rewrite applies to the mirror only: `library/busybox` becomes `docker-hub/library/busybox`.

```yaml
mirrors:
  docker.io:
    endpoint:
      - https://registry.example.com
    rewrite:
      "^(.*)$": "docker-hub/$1"
```

`make cluster` applies the registries file only when it creates the cluster: run `make cluster-delete` first to change it.

### Rootless podman

`K3D_EXTRA` in `local.mk` adds flags to `k3d cluster create`. Under rootless podman, the kubelet needs to run in a user namespace, and the k3d load balancer does not start, so the cluster goes without it:

```make
K3D_EXTRA := --no-lb --k3s-arg '--kubelet-arg=feature-gates=KubeletInUserNamespace=true@server:*'
```

The user systemd service must also delegate the `cpuset` and `io` cgroup controllers (`Delegate=cpu cpuset io memory pids`).

## Cluster access

Binnacle reads the kubeconfig like kubectl (`KUBECONFIG` files merged, else `~/.kube/config`), then the files added with Home > Add from kubeconfig (their paths are in `kubeconfigs.json`), and never writes them. An added file must agree with the others: Binnacle refuses one that defines a cluster, user or context of the same name differently, or whose contexts use a cluster or user of another file, and Home says why its contexts are missing. Home keeps a snapshot of each cluster opened (counts and versions only) in `snapshots.json` and the pinned clusters in `favourites.json`. Settings > Clusters edits the per-context overrides, which go in `connections.json` in the app config directory (`~/.config/com.binnacle.desktop/` on Linux), keyed by context name:

```json
{ "my-context": { "proxyUrl": "http://proxy:3128", "certificateAuthority": "/path/to/ca.pem", "tlsServerName": "api.internal", "connectTimeoutSeconds": 10 } }
```

The other cluster settings (display name, colour, environment, group, defaults) go in `clusters.json` next to it.

The Helm view runs the `helm` binary found on the `PATH`, or the one set in Settings > Clusters > Helm. The app passes it the kubeconfig files above in `KUBECONFIG`, the context, and the overrides of the context.

Helm > Repositories lists the chart repositories that the Argo CD Applications and the Flux HelmRepositories and HelmReleases of the cluster deploy from, and the ones added by hand, which go in `helmrepositories.json` for all clusters. The app reads `index.yaml`, the OCI registry API and the chart archives itself; the `helm repo` list of the host is not used. Repository credentials go in the OS keychain, and the app sends them only to their repository, over HTTPS or to this computer.

## Licence

Apache-2.0, see [LICENSE](LICENSE). `make licences` fails on a dependency whose licence is not in the allowlist in `deny.toml` (Rust) and `scripts/check-licences.mjs` (npm).
