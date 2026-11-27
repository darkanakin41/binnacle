# Install Binnacle

Download the files from the [releases page](https://github.com/darkanakin41/binnacle/releases). Each release has:

| File | For |
|---|---|
| `Binnacle_<version>_x64-setup.exe` | Windows 10 and 11 |
| `Binnacle_<version>_amd64.AppImage` | Any x86-64 Linux desktop |
| `Binnacle_<version>_amd64.deb` | Debian and Ubuntu |
| `Binnacle_<version>_universal.dmg` | macOS on Apple Silicon and Intel |
| `SHA256SUMS-windows`, `SHA256SUMS-linux`, `SHA256SUMS-macos` | Checksums of the files above |
| `latest.json`, `*.sig`, `Binnacle_<version>_universal.app.tar.gz` | The updater of installed apps: see [Updates](#updates) |

To download from a terminal:

```sh
curl -fLO https://github.com/darkanakin41/binnacle/releases/download/v0.1.0/Binnacle_0.1.0_amd64.AppImage
```

The examples below use version `0.1.0`. Replace it with the version you download.

Binnacle reads your kubeconfig and never writes it: see [Cluster access](../../README.md#cluster-access).

## Windows

1. Download `Binnacle_0.1.0_x64-setup.exe`.
2. Optional: check the file against `SHA256SUMS-windows`. In PowerShell, run `Get-FileHash .\Binnacle_0.1.0_x64-setup.exe` and compare the hash.
3. Run the installer. The installer is not signed yet, so Windows SmartScreen can block it. Click **More info**, then **Run anyway**.
4. Start Binnacle from the Start menu.

## macOS

1. Download `Binnacle_0.1.0_universal.dmg`.
2. Optional: check the file against `SHA256SUMS-macos`. In Terminal, run `cd ~/Downloads && shasum -a 256 --check SHA256SUMS-macos`.
3. Open the `.dmg` and drag Binnacle to Applications.
4. Start Binnacle. The app is not signed yet, so macOS blocks it at the first start. Do one of these:
   - Open System Settings > Privacy & Security, find the message about Binnacle, and click **Open Anyway**.
   - In Terminal, run `xattr -dr com.apple.quarantine /Applications/Binnacle.app`, then start Binnacle again.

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

## Updates

When Binnacle starts, it checks the releases page for a newer version. The check never installs anything by itself:

1. The status bar shows "A new version is available".
2. Click **Install and restart** to download it, or **Later** to keep the current version.
3. Binnacle downloads the new version, checks its signature, installs it and restarts. It refuses a download whose signature does not match.

To check at any time, open the command palette with Ctrl+K and run **Check for updates**. To stop the check at start, turn off Settings > General > **Check for updates**.

The Windows installer, the macOS app and the AppImage update themselves. The `.deb` package does not: Binnacle shows a link to the releases page instead. Download the new `.deb` and install it with `sudo apt install ./Binnacle_<version>_amd64.deb`.

## Check that it works

The Binnacle window opens and lists the contexts of your kubeconfig. With no kubeconfig, the list is empty.
