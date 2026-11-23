# Install Binnacle

Download the files from the [releases page](https://forgejo.local.darkanakin41.com/projects/binnacle/releases) in a browser where you are signed in to Forgejo. The repository is private, so a plain `curl` of a download link gets a 404. Each release has:

| File | For |
|---|---|
| `Binnacle_<version>_x64-setup.exe` | Windows 10 and 11 |
| `Binnacle_<version>_amd64.AppImage` | Any x86-64 Linux desktop |
| `Binnacle_<version>_amd64.deb` | Debian and Ubuntu |
| `SHA256SUMS-windows`, `SHA256SUMS-linux` | Checksums of the files above |

To download from a terminal, create a token in Forgejo (Settings > Applications, scope `read:repository`) and send it with each request:

```sh
TOKEN=<your token>
curl -fLO -H "Authorization: token $TOKEN" https://forgejo.local.darkanakin41.com/projects/binnacle/releases/download/v0.1.0/Binnacle_0.1.0_amd64.AppImage
```

The examples below use version `0.1.0`. Replace it with the version you download.

Binnacle reads your kubeconfig and never writes it: see [Cluster access](../../README.md#cluster-access).

## Windows

1. Download `Binnacle_0.1.0_x64-setup.exe`.
2. Optional: check the file against `SHA256SUMS-windows`. In PowerShell, run `Get-FileHash .\Binnacle_0.1.0_x64-setup.exe` and compare the hash.
3. Run the installer. The installer is not signed yet, so Windows SmartScreen can block it. Click **More info**, then **Run anyway**.
4. Start Binnacle from the Start menu.

## Ubuntu and Debian

### AppImage

```sh
cd ~/Downloads
sha256sum --check --ignore-missing SHA256SUMS-linux
chmod +x Binnacle_0.1.0_amd64.AppImage
./Binnacle_0.1.0_amd64.AppImage
```

If it fails with `dlopen(): error loading libfuse.so.2`, the system has no FUSE 2. Do one of these:

- Install FUSE 2: `sudo apt install libfuse2` (Ubuntu 22.04), or `sudo apt install libfuse2t64` (Ubuntu 24.04 and later).
- Run without FUSE: `./Binnacle_0.1.0_amd64.AppImage --appimage-extract-and-run`.

### .deb package

```sh
sudo apt install ./Binnacle_0.1.0_amd64.deb
```

Start Binnacle from the application menu. To remove it, run `sudo apt remove binnacle`.

## Fedora

The AppImage works on Fedora. There is no `.rpm` package.

```sh
sudo dnf install fuse-libs
chmod +x Binnacle_0.1.0_amd64.AppImage
./Binnacle_0.1.0_amd64.AppImage
```

If the window opens blank or white, start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1 ./Binnacle_0.1.0_amd64.AppImage`.

## Check that it works

The Binnacle window opens and lists the contexts of your kubeconfig. With no kubeconfig, the list is empty.
