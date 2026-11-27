# Updates: the signing key

Installed apps update from the `latest.json` of the latest GitHub release. The updater installs a bundle only when its
signature matches the public key built into the app. The release workflow signs the bundles with the private key.

## Where the key lives

| Part | Where |
|---|---|
| Public key | `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` |
| Private key | GitHub secret `TAURI_SIGNING_PRIVATE_KEY` |
| Private key password | GitHub secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |

`.github/workflows/release.yml` passes both secrets to `make release-linux`, `make release-windows` and
`make release-macos`. These targets fail when the private key is not set or the public key is empty, so a release never
ships unsigned bundles. Keep an offline copy of the private key and its password in the password manager.

## Create the key pair

```sh
docker compose run --rm dev sh -c 'corepack pnpm install --frozen-lockfile && corepack pnpm tauri signer generate -w /tmp/binnacle-updater.key'
```

Set a password when asked. GitHub refuses an empty secret, so the key needs one. Copy the content of
`/tmp/binnacle-updater.key` and the password to the two secrets, and the content of `/tmp/binnacle-updater.key.pub` to
`plugins.updater.pubkey`. The container and its copy of the key are removed when the command ends.

## Lose or rotate the key

**WARNING:** an installed app accepts only bundles signed with the key it was built with. If the private key is lost,
existing installs can no longer update: their users must download and install the next release by hand.

To rotate the key:

1. Create a new key pair, as above.
2. Release one version that still signs with the old key but carries the new public key in `tauri.conf.json`.
3. Wait until most users run that version, then replace the two secrets with the new private key and its password.

Installs older than step 2 then stop updating and must install the next release by hand.
