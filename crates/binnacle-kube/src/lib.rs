pub mod access;
mod client;
pub mod search;
pub mod store;
mod watch;

pub use client::{ConnectError, ConnectionOverride, client};
pub use kube::config::Kubeconfig;
pub use watch::{Kind, Subscription, Update, WatchManager, WatchSettings};

/// A kubeconfig context, as listed on the cluster list.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct ClusterEntry {
    pub context: String,
    pub server: Option<String>,
}

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The contexts of a kubeconfig in file order, each with the server of its cluster.
pub fn cluster_entries(config: &Kubeconfig) -> Vec<ClusterEntry> {
    config
        .contexts
        .iter()
        .map(|named| {
            let server = named.context.as_ref().and_then(|context| {
                config
                    .clusters
                    .iter()
                    .find(|cluster| cluster.name == context.cluster)
                    .and_then(|cluster| cluster.cluster.as_ref()?.server.clone())
            });
            ClusterEntry {
                context: named.name.clone(),
                server,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exposes_the_crate_version() {
        assert_eq!(super::version(), "0.1.0");
    }

    #[test]
    fn lists_each_context_with_the_server_of_its_cluster() {
        let config = Kubeconfig::from_yaml(
            r#"
apiVersion: v1
kind: Config
clusters:
  - name: lab
    cluster: { server: "https://lab.example:6443" }
contexts:
  - name: lab-admin
    context: { cluster: lab, user: admin }
  - name: orphan
    context: { cluster: missing, user: admin }
users:
  - name: admin
    user: {}
"#,
        )
        .unwrap();

        assert_eq!(
            cluster_entries(&config),
            vec![
                ClusterEntry {
                    context: "lab-admin".into(),
                    server: Some("https://lab.example:6443".into()),
                },
                ClusterEntry {
                    context: "orphan".into(),
                    server: None,
                },
            ]
        );
    }
}
