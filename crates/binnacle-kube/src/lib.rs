pub mod access;
pub mod actions;
pub mod argo;
pub mod argocd;
mod cause;
pub mod certmanager;
pub mod charts;
mod client;
pub mod detail;
mod eso;
pub mod forward;
pub mod health;
pub mod helm;
pub mod identity;
pub mod list_metrics;
pub mod logs;
pub mod metrics;
pub mod overview;
pub mod packs;
pub mod promql;
pub mod provenance;
pub mod relations;
mod schedule;
pub mod search;
pub mod secrets;
pub mod shell;
pub mod snapshot;
pub mod store;
pub mod traefik;
mod watch;

pub use client::{ConnectError, ConnectionOverride, Impersonation, client, client_as};
pub use kube::Client;
pub use kube::config::{AuthInfo, Kubeconfig, KubeconfigError};
pub use watch::{Kind, Outage, Subscription, Update, WatchCounts, WatchManager, WatchSettings};

/// A kubeconfig context, as listed on Home.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct ClusterEntry {
    pub context: String,
    pub server: Option<String>,
    /// How the context user authenticates, as Settings > Clusters names it.
    pub auth: Option<String>,
    /// The file the user added the context from, or None for the kubeconfig kubectl reads.
    pub source: Option<String>,
}

/// A kubeconfig and the file the user added it from, or None for the kubeconfig kubectl reads.
pub type Source = (Option<String>, Kubeconfig);

/// The kubeconfig kubectl reads (`KUBECONFIG` or `~/.kube/config`), then each of the `added` files. A file that does
/// not exist is left out, so a first run without a kubeconfig gets no sources rather than an error.
pub fn kubeconfig_sources(added: &[String]) -> Result<Vec<Source>, KubeconfigError> {
    let missing = |error: &KubeconfigError| match error {
        KubeconfigError::FindPath => true,
        KubeconfigError::ReadConfig(error, _) => error.kind() == std::io::ErrorKind::NotFound,
        _ => false,
    };
    let mut sources = Vec::new();
    match Kubeconfig::read() {
        Err(error) if missing(&error) => {}
        read => sources.push((None, read?)),
    }
    for path in added {
        match Kubeconfig::read_from(path) {
            Err(error) if missing(&error) => {}
            read => sources.push((Some(path.clone()), read?)),
        }
    }
    Ok(sources)
}

/// The sources merged as kubectl merges `KUBECONFIG` files: the first file that names a context wins.
pub fn merged(sources: Vec<Source>) -> Result<Kubeconfig, KubeconfigError> {
    sources
        .into_iter()
        .try_fold(Kubeconfig::default(), |all, (_, next)| all.merge(next))
}

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The contexts of the sources in file order, each with the server of its cluster, from the first source that names it.
pub fn cluster_entries(sources: &[Source]) -> Vec<ClusterEntry> {
    let mut seen = std::collections::HashSet::new();
    sources
        .iter()
        .flat_map(|(source, config)| {
            config
                .contexts
                .iter()
                .map(move |named| (source, config, named))
        })
        .filter(|(_, _, named)| seen.insert(named.name.clone()))
        .map(|(source, config, named)| {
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
                source: source.clone(),
            }
        })
        .collect()
}

/// The command that signs the user of `context` in again, for the exec plugins whose login the app knows. For the
/// others, connecting again runs the plugin again, which is how plugins such as kubelogin open the browser.
/// shortcut: knows the AWS CLI with SSO and the GKE plugin only; add a plugin when its users ask for it.
pub fn login_command(kubeconfig: &Kubeconfig, context: &str) -> Option<Vec<String>> {
    let exec = exec_of(kubeconfig, context)?;
    let command = exec.command.as_deref()?;
    let words = |all: &[&str]| all.iter().map(|word| word.to_string()).collect::<Vec<_>>();
    match std::path::Path::new(command).file_stem()?.to_str()? {
        "aws" => {
            let args = exec.args.as_deref().unwrap_or_default();
            let profile = args
                .iter()
                .position(|arg| arg == "--profile")
                .and_then(|at| args.get(at + 1))
                .or_else(|| {
                    exec.env
                        .iter()
                        .flatten()
                        .find(|var| var.get("name").is_some_and(|name| name == "AWS_PROFILE"))?
                        .get("value")
                });
            let mut login = words(&[command, "sso", "login"]);
            login.extend(
                profile
                    .map(|profile| ["--profile".into(), profile.clone()])
                    .into_iter()
                    .flatten(),
            );
            Some(login)
        }
        "gke-gcloud-auth-plugin" => Some(words(&["gcloud", "auth", "login"])),
        _ => None,
    }
}

/// The command line the exec plugin of `context` runs to get a token, such as `aws eks get-token --cluster-name prod`.
pub fn exec_command(kubeconfig: &Kubeconfig, context: &str) -> Option<String> {
    let exec = exec_of(kubeconfig, context)?;
    let command = exec.command.as_deref()?;
    Some(
        std::iter::once(command)
            .chain(exec.args.iter().flatten().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" "),
    )
}

fn exec_of<'a>(kubeconfig: &'a Kubeconfig, context: &str) -> Option<&'a kube::config::ExecConfig> {
    let named = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)?;
    let user = named.context.as_ref()?.user.as_ref()?;
    kubeconfig
        .auth_infos
        .iter()
        .find(|named| &named.name == user)?
        .auth_info
        .as_ref()?
        .exec
        .as_ref()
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
    fn lists_each_context_with_its_server_from_the_first_source_that_names_it() {
        let config = |yaml: &str| Kubeconfig::from_yaml(yaml).unwrap();
        let sources = vec![
            (
                None,
                config(
                    r#"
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
                ),
            ),
            (
                Some("/home/me/work.yaml".to_string()),
                config(
                    r#"
contexts:
  - name: lab-admin
    context: { cluster: other, user: admin }
  - name: work
    context: { cluster: missing, user: admin }
"#,
                ),
            ),
        ];

        assert_eq!(
            cluster_entries(&sources),
            vec![
                ClusterEntry {
                    context: "lab-admin".into(),
                    server: Some("https://lab.example:6443".into()),
                    auth: Some("Client certificate".into()),
                    source: None,
                },
                ClusterEntry {
                    context: "orphan".into(),
                    server: None,
                    auth: Some("Exec plugin: aws".into()),
                    source: None,
                },
                ClusterEntry {
                    context: "work".into(),
                    server: None,
                    auth: None,
                    source: Some("/home/me/work.yaml".into()),
                },
            ]
        );
    }

    #[test]
    fn signs_in_again_with_the_login_command_of_a_known_exec_plugin() {
        let kubeconfig = Kubeconfig::from_yaml(
            r#"
contexts:
  - { name: eks, context: { cluster: c, user: sso } }
  - { name: eks-env, context: { cluster: c, user: sso-env } }
  - { name: gke, context: { cluster: c, user: gke } }
  - { name: oidc, context: { cluster: c, user: oidc } }
  - { name: cert, context: { cluster: c, user: cert } }
users:
  - name: sso
    user: { exec: { apiVersion: client.authentication.k8s.io/v1, command: /usr/bin/aws, args: [eks, get-token, --profile, work] } }
  - name: sso-env
    user: { exec: { apiVersion: client.authentication.k8s.io/v1, command: aws, env: [{ name: AWS_PROFILE, value: lab }] } }
  - name: gke
    user: { exec: { apiVersion: client.authentication.k8s.io/v1, command: gke-gcloud-auth-plugin } }
  - name: oidc
    user: { exec: { apiVersion: client.authentication.k8s.io/v1, command: kubectl, args: [oidc-login, get-token] } }
  - name: cert
    user: { client-certificate-data: Y2VydA== }
"#,
        )
        .unwrap();
        let login = |context| login_command(&kubeconfig, context).map(|words| words.join(" "));
        assert_eq!(
            login("eks").as_deref(),
            Some("/usr/bin/aws sso login --profile work")
        );
        assert_eq!(
            login("eks-env").as_deref(),
            Some("aws sso login --profile lab")
        );
        assert_eq!(login("gke").as_deref(), Some("gcloud auth login"));
        assert_eq!(login("oidc"), None);
        assert_eq!(login("cert"), None);
        assert_eq!(login("missing"), None);
        let exec = |context| exec_command(&kubeconfig, context);
        assert_eq!(
            exec("eks").as_deref(),
            Some("/usr/bin/aws eks get-token --profile work")
        );
        assert_eq!(exec("gke").as_deref(), Some("gke-gcloud-auth-plugin"));
        assert_eq!(
            exec("oidc").as_deref(),
            Some("kubectl oidc-login get-token")
        );
        assert_eq!(exec("cert"), None);
    }

    #[test]
    fn leaves_out_an_added_file_that_no_longer_exists() {
        let sources = kubeconfig_sources(&["/nonexistent/kubeconfig".into()]).unwrap();
        assert!(sources.iter().all(|(source, _)| source.is_none()));
    }
}
