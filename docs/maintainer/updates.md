# Updates: the signing key

Installed apps update from the `latest.json` of the latest GitHub release. The updater installs a bundle only when its
signature matches the public key built into the app. The release workflow signs the bundles with the private key.

## How a release is signed

`.github/workflows/release.yml` keeps the private key away from everything that builds the app, since a dependency's
build script could read it:

1. The `linux`, `windows` and `macos` jobs run the `make release-*` targets, which build unsigned bundles. They have no
   access to the key.
2. The `sign` job downloads the bundles and signs the three the updater installs: the AppImage, the Windows installer and
   the macOS `.app.tar.gz`. It runs only the Tauri CLI, at a pinned version and checksum, never code from the repository.
   Each signature carries the version of the release.
3. The `upload` job checks each signature against the public key and the version, and each file against its checksum. It
   then uploads the files with `latest.json`, and publishes the release. When a check fails, it publishes nothing.

semantic-release creates the release as a draft, which only maintainers see. Until the `upload` job publishes it, installed
apps update from the release before it. If a build fails or gets no runner, run the failed jobs again.

Installed apps refuse a signature without the version that `latest.json` announces (`requireSignedVersion`).

When you update `@tauri-apps/cli`, set the same version in the `sign` job, with the SHA-256 that GitHub shows for
`cargo-tauri-x86_64-unknown-linux-gnu.tgz` on that Tauri release.

To rebuild the bundles of a tag, start the workflow from that tag: `gh workflow run release.yml --ref v1.2.3 -f tag=v1.2.3`.
The build targets and the workflow then come from the same version.

## Where the key lives

| Part | Where |
|---|---|
| Public key of the app | `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` |
| Public key the release is checked with | `UPDATER_PUBKEY` in `.github/workflows/release.yml` |
| Private key | GitHub secret `TAURI_SIGNING_PRIVATE_KEY` |
| Private key password | GitHub secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |

Both public keys are the same, except during a rotation. Keep an offline copy of the private key and its password in the
password manager.

## Create the key pair

```sh
docker compose run --rm dev sh -c 'corepack pnpm install --frozen-lockfile && corepack pnpm tauri signer generate -w /tmp/binnacle-updater.key'
```

Set a password when asked. GitHub refuses an empty secret, so the key needs one. Copy the content of
`/tmp/binnacle-updater.key` and the password to the two secrets, and the content of `/tmp/binnacle-updater.key.pub` to
`plugins.updater.pubkey` and `UPDATER_PUBKEY`. The container and its copy of the key are removed when the command ends.

## Lose or rotate the key

**WARNING:** an installed app accepts only bundles signed with the key it was built with. If the private key is lost,
existing installs can no longer update: their users must download and install the next release by hand.

To rotate the key:

1. Create a new key pair, as above.
2. Release one version that still signs with the old key but carries the new public key in `tauri.conf.json`.
   Leave `UPDATER_PUBKEY` as it is.
3. Wait until most users run that version, then replace the two secrets with the new private key and its password, and
   set `UPDATER_PUBKEY` to the new public key.

Installs older than step 2 then stop updating and must install the next release by hand.
