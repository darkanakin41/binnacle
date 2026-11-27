//! Updates from the manifest each GitHub release carries, `latest.json`. The updater plugin installs a bundle only when
//! its signature matches the public key in tauri.conf.json.

use serde::Serialize;
use tauri::{AppHandle, ipc::Channel};
use tauri_plugin_updater::UpdaterExt;

/// A release newer than the running build.
#[derive(Serialize)]
pub struct Available {
    version: String,
    notes: Option<String>,
    /// False for a build the updater cannot replace, such as a .deb: the webview links to the releases instead.
    installable: bool,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// The updater replaces an AppImage on Linux, never a package that dpkg owns.
fn installs_itself(appimage: bool) -> bool {
    !cfg!(target_os = "linux") || appimage
}

fn from_env() -> bool {
    installs_itself(std::env::var_os("APPIMAGE").is_some())
}

/// The newest release, when it is newer than this build.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<Available>, String> {
    // Dev and e2e builds stay off the network, and their version means nothing to the releases.
    if cfg!(debug_assertions) {
        return Err("Debug builds do not check for updates".into());
    }
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    Ok(update.map(|update| Available {
        version: update.version,
        notes: update.body,
        installable: from_env(),
    }))
}

/// Downloads the newest release, installs it once its signature matches, and restarts into it.
#[tauri::command]
pub async fn install_update(app: AppHandle, progress: Channel<Progress>) -> Result<(), String> {
    if cfg!(debug_assertions) || !from_env() {
        return Err("This installation cannot update itself".into());
    }
    let Some(update) = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
    else {
        return Err("No update is available".into());
    };
    let mut downloaded = 0;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk as u64;
                // A closed channel only loses the progress, not the update.
                let _ = progress.send(Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use tauri_plugin_updater::{Error, Update};

    // A throwaway key pair made for these tests; its private key was never kept.
    const PUBKEY: &str = include_str!("../tests/updater/test-only.key.pub");
    const ARTIFACT: &[u8] = include_bytes!("../tests/updater/artifact");
    const SIGNATURE: &str = include_str!("../tests/updater/artifact.sig");

    /// Serves `latest.json` announcing `version` with the signature of ARTIFACT, and `bundle` as its download.
    fn serve(version: &str, bundle: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let manifest = serde_json::json!({
            "version": version,
            "platforms": { "test": { "url": format!("{base}/bundle"), "signature": SIGNATURE } },
        })
        .to_string();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut request = [0; 1024];
                let read = stream.read(&mut request).unwrap();
                let body = if request[..read].starts_with(b"GET /latest.json") {
                    manifest.as_bytes()
                } else {
                    &bundle
                };
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                stream.write_all(body).unwrap();
            }
        });
        format!("{base}/latest.json")
    }

    /// What the plugin, set up as the app sets it up but with the test key, finds at `endpoint`. The mock app is 0.1.0.
    fn check(endpoint: String) -> Option<Update> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({ "pubkey": PUBKEY, "endpoints": [endpoint] }),
        );
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        // A path of its own, so a failed check could never replace the test binary.
        let updater = app
            .updater_builder()
            .target("test")
            .executable_path(std::env::temp_dir().join("binnacle-updater-test"))
            .build()
            .unwrap();
        tauri::async_runtime::block_on(updater.check()).unwrap()
    }

    fn download(update: &Update) -> Result<Vec<u8>, Error> {
        tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
    }

    #[test]
    fn a_signed_update_downloads() {
        let update = check(serve("99.0.0", ARTIFACT.to_vec())).expect("99.0.0 is newer");
        assert_eq!(download(&update).unwrap(), ARTIFACT);
    }

    #[test]
    fn a_tampered_update_is_rejected() {
        let mut tampered = ARTIFACT.to_vec();
        tampered[0] ^= 1;
        let update = check(serve("99.0.0", tampered.clone())).expect("99.0.0 is newer");
        assert!(matches!(download(&update), Err(Error::Minisign(_))));
        // Install verifies the bytes again before it touches the installed app.
        assert!(matches!(update.install(&tampered), Err(Error::Minisign(_))));
    }

    #[test]
    fn the_running_version_is_no_update() {
        assert!(check(serve("0.1.0", ARTIFACT.to_vec())).is_none());
    }

    #[test]
    fn only_an_appimage_installs_itself_on_linux() {
        assert!(installs_itself(true));
        assert_eq!(installs_itself(false), !cfg!(target_os = "linux"));
    }
}
