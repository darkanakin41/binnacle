use binnacle_kube::{ClusterEntry, Kubeconfig, cluster_entries};

/// Reads the kubeconfig the way kubectl does, honouring KUBECONFIG.
#[tauri::command]
fn list_clusters() -> Result<Vec<ClusterEntry>, String> {
    Kubeconfig::read()
        .map(|config| cluster_entries(&config))
        .map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![list_clusters])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn main_window_is_titled_binnacle() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().app.windows[0].title, "Binnacle");
    }
}
