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
    /// How the context user authenticates, as Settings > Clusters names it.
    pub auth: Option<String>,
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
            let auth = named.context.as_ref().and_then(|context| {
                config
                    .auth_infos
                    .iter()
                    .find(|user| Some(&user.name) == context.user.as_ref())
                    .and_then(|user| auth_method(user.auth_info.as_ref()?))
            });
            ClusterEntry {
                context: named.name.clone(),
                server,
                auth,
            }
        })
        .collect()
}

fn auth_method(user: &kube::config::AuthInfo) -> Option<String> {
    if let Some(exec) = &user.exec {
        let command = exec.command.as_deref().unwrap_or_default();
        return Some(format!("Exec plugin: {command}"));
    }
    if let Some(provider) = &user.auth_provider {
        return Some(format!("Auth provider: {}", provider.name));
    }
    if user.client_certificate.is_some() || user.client_certificate_data.is_some() {
        return Some("Client certificate".into());
    }
    if user.token.is_some() || user.token_file.is_some() {
        return Some("Token".into());
    }
    user.username
        .as_ref()
        .map(|_| "Username and password".into())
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
    context: { cluster: missing, user: sso }
users:
  - name: admin
    user: { client-certificate-data: Y2VydA== }
  - name: sso
    user: { exec: { apiVersion: client.authentication.k8s.io/v1, command: aws } }
"#,
        )
        .unwrap();

        assert_eq!(
            cluster_entries(&config),
            vec![
                ClusterEntry {
                    context: "lab-admin".into(),
                    server: Some("https://lab.example:6443".into()),
                    auth: Some("Client certificate".into()),
                },
                ClusterEntry {
                    context: "orphan".into(),
                    server: None,
                    auth: Some("Exec plugin: aws".into()),
                },
            ]
        );
    }
}
