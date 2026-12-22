//! The two commands that read a Secret value, each on an explicit user action: reveal sends it to the webview, copy puts
//! it on the clipboard without the webview ever holding it.
use std::hash::BuildHasher;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use binnacle_kube::{ConnectError, WatchManager};
use tauri::State;

/// One clipboard for the app's life: on X11 the copied text lives only as long as the process that owns it serves it.
#[derive(Default, Clone)]
pub struct Clipboard(Arc<Mutex<Option<arboard::Clipboard>>>);

impl Clipboard {
    fn with<T>(
        &self,
        use_it: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>,
    ) -> Result<T, ConnectError> {
        let mut clipboard = self.0.lock().unwrap();
        let clipboard = match clipboard.as_mut() {
            Some(clipboard) => clipboard,
            None => clipboard.insert(arboard::Clipboard::new()?),
        };
        Ok(use_it(clipboard)?)
    }
}

/// Asks clipboard managers not to keep what `set` copies: their history would outlive the timed clear.
fn unrecorded(set: arboard::Set<'_>) -> arboard::Set<'_> {
    #[cfg(target_os = "linux")]
    return arboard::SetExtLinux::exclude_from_history(set);
    #[cfg(target_os = "macos")]
    return arboard::SetExtApple::exclude_from_history(set);
    // Covers the history and the cloud clipboard.
    #[cfg(target_os = "windows")]
    return arboard::SetExtWindows::exclude_from_monitoring(set);
}

/// The value of `key` in the Secret `name`, for the webview to show until its reveal ends.
#[tauri::command]
pub async fn reveal_secret(
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
    key: String,
) -> Result<String, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::secrets::value(&client, &namespace, &name, &key).await
}

/// Copies the value of `key` in the Secret `name` to the clipboard, outside its history, and clears the clipboard
/// `clear_after_ms` later if it still holds that value, so a copy made since stays.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn copy_secret(
    watches: State<'_, WatchManager>,
    clipboard: State<'_, Clipboard>,
    context: String,
    namespace: String,
    name: String,
    key: String,
    clear_after_ms: u64,
) -> Result<(), ConnectError> {
    let client = watches.client(&context).await?;
    let value = binnacle_kube::secrets::value(&client, &namespace, &name, &key).await?;
    // Only a keyed hash of the value waits for the timeout, not the value itself.
    let hasher = std::hash::RandomState::new();
    let copied = hasher.hash_one(&value);
    clipboard.with(|clipboard| unrecorded(clipboard.set()).text(value))?;
    let clipboard = clipboard.inner().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(clear_after_ms));
        let _ = clipboard.with(|clipboard| match clipboard.get_text() {
            Ok(now) if hasher.hash_one(&now) == copied => clipboard.clear(),
            _ => Ok(()),
        });
    });
    Ok(())
}
