# Binnacle

A fast desktop IDE for Kubernetes, built with Tauri, Rust and React.

## Run

Prerequisites on the host: the [Tauri prerequisites](https://tauri.app/start/prerequisites/) (Rust toolchain and system webview libraries), Node.js 24 with Corepack, and Docker. `make cluster`, `make e2e` and `make ci` also need [k3d](https://k3d.io).

```sh
make        # list the targets
make dev    # open the app with hot reload
make storybook  # browse the components on http://localhost:6006
make test   # run the Rust, frontend and Storybook tests in Docker Compose
make e2e    # run the end-to-end tests in Docker against the k3d cluster
make ci     # run what CI runs: format check, lint, licences, tests, e2e
make cluster  # create a local k3d cluster, kubectl context k3d-binnacle
```

## Licence

Apache-2.0, see [LICENSE](LICENSE). `make licences` fails on a dependency whose licence is not in the allowlist in `deny.toml` (Rust) and `scripts/check-licences.mjs` (npm).
