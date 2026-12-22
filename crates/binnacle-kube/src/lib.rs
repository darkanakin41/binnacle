pub mod access;
pub mod actions;
pub mod argo;
pub mod argocd;
mod cause;
pub mod certmanager;
pub mod charts;
mod client;
pub mod debug;
pub mod detail;
mod eso;
#[cfg(test)]
mod exec_fake;
pub mod files;
pub mod forward;
pub mod health;
pub mod helm;
pub mod identity;
pub mod list_metrics;
pub mod logs;
pub mod metrics;
pub mod origins;
pub mod overview;
pub mod packs;
pub mod promql;
pub mod provenance;
pub mod relations;
pub mod revisions;
mod schedule;
pub mod search;
pub mod secrets;
pub mod shell;
pub mod snapshot;
pub mod store;
pub mod traefik;
mod watch;

pub use client::{ConnectError, ConnectionOverride, Impersonation, client, client_as};
use std::collections::{HashMap, HashSet};

use kube::config::{Cluster, Context};

pub use kube::Client;
pub use kube::config::{AuthInfo, Kubeconfig, KubeconfigError};
pub use watch::{
    Kind, ObjectChange, Outage, Subscription, Update, WatchCounts, WatchManager, WatchSettings,
};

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

/// A file the user added whose contexts are left out, and why.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RefusedFile {
    pub path: String,
    pub reason: String,
}

/// The one kubeconfig that Home shows and the clients connect with: the kubeconfig kubectl reads, then the files the
/// user added that agree with it.
#[derive(Default)]
pub struct Kubeconfigs {
    pub merged: Kubeconfig,
    /// The added files that are part of `merged`.
    pub added: Vec<String>,
    pub refused: Vec<RefusedFile>,
    /// The added file each context came from.
    sources: HashMap<String, String>,
}

impl Kubeconfigs {
    /// Reads `KUBECONFIG` or `~/.kube/config` as kubectl does, then each of the `added` files. A file that does not
    /// exist is left out, so a first run without a kubeconfig gets no contexts rather than an error.
    pub fn read(added: &[String]) -> Result<Self, KubeconfigError> {
        let first = match Kubeconfig::read() {
            Err(error) if missing(&error) => Kubeconfig::default(),
            read => read?,
        };
        Ok(Self::with_added(first, added))
    }

    fn with_added(first: Kubeconfig, added: &[String]) -> Self {
        let mut all = Self {
            merged: first,
            ..Self::default()
        };
        for path in added {
            let accepted = match Kubeconfig::read_from(path) {
                Err(error) if missing(&error) => continue,
                Err(error) => Err(error.to_string()),
                Ok(file) => all.add(path, file),
            };
            if let Err(reason) = accepted {
                all.refused.push(RefusedFile {
                    path: path.clone(),
                    reason,
                });
            }
        }
        all
    }

    /// Adds the contexts of `file`, which the user added from `path`, or says why it cannot.
    pub fn add(&mut self, path: &str, file: Kubeconfig) -> Result<(), String> {
        let clashes = clashes(&self.merged, &file);
        if !clashes.is_empty() {
            return Err(format!(
                "Binnacle cannot use this kubeconfig with the others: {}. Rename these entries in the file, then add it again.",
                clashes.join("; ")
            ));
        }
        let known: HashSet<String> = context_names(&self.merged).collect();
        let sources: Vec<_> = context_names(&file)
            .filter(|name| !known.contains(name))
            .map(|name| (name, path.to_owned()))
            .collect();
        self.merged = self
            .merged
            .clone()
            .merge(file)
            .map_err(|error| error.to_string())?;
        self.sources.extend(sources);
        self.added.push(path.to_owned());
        Ok(())
    }

    /// The contexts in file order, each with the server and the user a client of it connects with.
    pub fn entries(&self) -> Vec<ClusterEntry> {
        let mut seen = HashSet::new();
        self.merged
            .contexts
            .iter()
            .filter(|named| seen.insert(&named.name))
            .map(|named| {
                let (cluster, user) = target(&self.merged, &named.name);
                ClusterEntry {
                    context: named.name.clone(),
                    server: cluster.and_then(|cluster| cluster.server.clone()),
                    auth: user.and_then(auth_method),
                    source: self.sources.get(&named.name).cloned(),
                }
            })
            .collect()
    }
}

fn missing(error: &KubeconfigError) -> bool {
    match error {
        KubeconfigError::FindPath => true,
        KubeconfigError::ReadConfig(error, _) => error.kind() == std::io::ErrorKind::NotFound,
        _ => false,
    }
}

fn context_names(kubeconfig: &Kubeconfig) -> impl Iterator<Item = String> {
    kubeconfig.contexts.iter().map(|named| named.name.clone())
}

/// The cluster and the user that a client of `context` connects with.
fn target<'a>(
    kubeconfig: &'a Kubeconfig,
    context: &str,
) -> (Option<&'a Cluster>, Option<&'a AuthInfo>) {
    let context = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .and_then(|named| named.context.as_ref());
    let cluster = context.and_then(|context| {
        kubeconfig
            .clusters
            .iter()
            .find(|named| named.name == context.cluster)?
            .cluster
            .as_ref()
    });
    let user = context.and_then(|context| {
        kubeconfig
            .auth_infos
            .iter()
            .find(|named| Some(&named.name) == context.user.as_ref())?
            .auth_info
            .as_ref()
    });
    (cluster, user)
}

/// Whether both kubeconfigs connect `context` to the same server with the same login.
fn same_target(one: &Kubeconfig, other: &Kubeconfig, context: &str) -> bool {
    let ((cluster, user), (other_cluster, other_user)) =
        (target(one, context), target(other, context));
    connection(&cluster) == connection(&other_cluster)
        && connection(&user) == connection(&other_user)
}

/// A cluster or a user without its extensions, which tools such as minikube date at each start.
fn connection(definition: &impl serde::Serialize) -> serde_json::Value {
    let mut definition = serde_json::to_value(definition).unwrap_or_default();
    if let Some(fields) = definition.as_object_mut() {
        fields.remove("extensions");
    }
    definition
}

/// Why `file` cannot be merged into `all`. Files merge by name and the first one wins, so a name with two meanings
/// would send a login to a server it is not for, or a context to another cluster. A context whose default namespace
/// alone differs is no clash.
fn clashes(all: &Kubeconfig, file: &Kubeconfig) -> Vec<String> {
    let differs =
        |kind: &str, name: &str| format!("another one defines the {kind} \"{name}\" differently");
    let clusters = file.clusters.iter().filter_map(|named| {
        let known = all.clusters.iter().find(|known| known.name == named.name)?;
        (connection(&known.cluster) != connection(&named.cluster))
            .then(|| differs("cluster", &named.name))
    });
    let users = file.auth_infos.iter().filter_map(|named| {
        let known = all
            .auth_infos
            .iter()
            .find(|known| known.name == named.name)?;
        (connection(&known.auth_info) != connection(&named.auth_info))
            .then(|| differs("user", &named.name))
    });
    let contexts = file.contexts.iter().filter_map(|named| {
        let known = all.contexts.iter().find(|known| known.name == named.name)?;
        let refers = |context: &Option<Context>| {
            context
                .as_ref()
                .map(|context| (context.cluster.clone(), context.user.clone()))
        };
        (refers(&known.context) != refers(&named.context)).then(|| differs("context", &named.name))
    });
    clusters
        .chain(users)
        .chain(contexts)
        .chain(borrowed(file, all).map(|(context, entry)| {
            format!("its context \"{context}\" uses the {entry} of another one")
        }))
        .chain(borrowed(all, file).map(|(context, entry)| {
            format!("the context \"{context}\" of another one would use its {entry}")
        }))
        .collect()
}

/// The contexts of `file` that name a cluster or a user only `other` defines, each with that cluster or user.
fn borrowed<'a>(
    file: &'a Kubeconfig,
    other: &'a Kubeconfig,
) -> impl Iterator<Item = (&'a str, String)> {
    let cluster =
        |all: &Kubeconfig, name: &str| all.clusters.iter().any(|named| named.name == name);
    let user = |all: &Kubeconfig, name: &str| all.auth_infos.iter().any(|named| named.name == name);
    file.contexts.iter().flat_map(move |named| {
        let context = named.context.as_ref();
        let of_cluster = context
            .map(|context| &context.cluster)
            .filter(|name| !cluster(file, name) && cluster(other, name))
            .map(|name| format!("cluster \"{name}\""));
        let of_user = context
            .and_then(|context| context.user.as_ref())
            .filter(|name| !user(file, name) && user(other, name))
            .map(|name| format!("user \"{name}\""));
        of_cluster
            .into_iter()
            .chain(of_user)
            .map(|entry| (named.name.as_str(), entry))
    })
}

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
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
    target(kubeconfig, context).1?.exec.as_ref()
}

fn auth_method(user: &AuthInfo) -> Option<String> {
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

    fn config(yaml: &str) -> Kubeconfig {
        Kubeconfig::from_yaml(yaml).unwrap()
    }

    /// A kubeconfig whose cluster, user and context are all named `default`, as k3s writes it.
    fn k3s(server: &str, token: &str) -> Kubeconfig {
        config(&format!(
            r#"
clusters: [{{ name: default, cluster: {{ server: "{server}" }} }}]
contexts: [{{ name: default, context: {{ cluster: default, user: default }} }}]
users: [{{ name: default, user: {{ token: {token} }} }}]
"#
        ))
    }

    fn with(first: Kubeconfig) -> Kubeconfigs {
        Kubeconfigs::with_added(first, &[])
    }

    #[test]
    fn lists_each_context_with_its_server_its_login_and_its_file() {
        let mut all = with(config(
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
        ));
        all.add(
            "/home/me/work.yaml",
            config(
                r#"
clusters:
  - name: work
    cluster: { server: "https://work.example:6443" }
contexts:
  - name: work
    context: { cluster: work, user: jane }
  - name: nobody
    context: { cluster: work, user: nowhere }
users:
  - name: jane
    user: { token: t }
"#,
            ),
        )
        .unwrap();

        let entry =
            |context: &str, server: Option<&str>, auth: Option<&str>, source: Option<&str>| {
                ClusterEntry {
                    context: context.into(),
                    server: server.map(Into::into),
                    auth: auth.map(Into::into),
                    source: source.map(Into::into),
                }
            };
        let work = Some("/home/me/work.yaml");
        assert_eq!(
            all.entries(),
            [
                entry(
                    "lab-admin",
                    Some("https://lab.example:6443"),
                    Some("Client certificate"),
                    None
                ),
                entry("orphan", None, Some("Exec plugin: aws"), None),
                entry(
                    "work",
                    Some("https://work.example:6443"),
                    Some("Token"),
                    work
                ),
                entry("nobody", Some("https://work.example:6443"), None, work),
            ]
        );
    }

    #[test]
    fn refuses_an_added_file_that_names_its_user_like_another_login() {
        let mut all = with(config(
            r#"
clusters: [{ name: main, cluster: { server: "https://main.example" } }]
contexts: [{ name: main, context: { cluster: main, user: admin } }]
users: [{ name: admin, user: { token: main-token } }]
"#,
        ));
        let added = config(
            r#"
clusters: [{ name: other, cluster: { server: "https://other.example" } }]
contexts: [{ name: other, context: { cluster: other, user: admin } }]
users: [{ name: admin, user: { token: other-token } }]
"#,
        );

        let reason = all.add("/added.yaml", added).unwrap_err();

        assert!(
            reason.contains(r#"the user "admin" differently"#),
            "{reason}"
        );
        assert!(!reason.contains("token"), "{reason}");
        assert_eq!(context_names(&all.merged).collect::<Vec<_>>(), ["main"]);
        assert!(all.added.is_empty());
    }

    #[test]
    fn refuses_an_added_file_that_borrows_a_cluster_or_a_login() {
        let main = || with(k3s("https://main.example", "main-token"));
        let borrows_user = config(
            r#"
clusters: [{ name: other, cluster: { server: "https://other.example" } }]
contexts: [{ name: other, context: { cluster: other, user: default } }]
"#,
        );
        let reason = main().add("/added.yaml", borrows_user).unwrap_err();
        assert!(
            reason.contains(r#"its context "other" uses the user "default""#),
            "{reason}"
        );

        let borrows_cluster = config(
            r#"
contexts: [{ name: lab, context: { cluster: default, user: jane } }]
users: [{ name: jane, user: { token: t } }]
"#,
        );
        let reason = main().add("/added.yaml", borrows_cluster).unwrap_err();
        assert!(
            reason.contains(r#"its context "lab" uses the cluster "default""#),
            "{reason}"
        );

        let mut incomplete = with(config(
            r#"
contexts: [{ name: main, context: { cluster: gone, user: admin } }]
users: [{ name: admin, user: { token: main-token } }]
"#,
        ));
        let completes = config(r#"clusters: [{ name: gone, cluster: { server: "https://x" } }]"#);
        let reason = incomplete.add("/added.yaml", completes).unwrap_err();
        assert!(
            reason.contains(r#"the context "main" of another one would use its cluster "gone""#),
            "{reason}"
        );
    }

    #[test]
    fn accepts_an_added_file_that_repeats_the_same_definitions() {
        let mut all = with(k3s("https://main.example", "t"));
        let mut again = k3s("https://main.example", "t");
        again.clusters[0].cluster.as_mut().unwrap().extensions = Some(Vec::new());
        again.contexts[0].context.as_mut().unwrap().namespace = Some("shop".into());

        all.add("/again.yaml", again).unwrap();

        assert_eq!(all.entries().len(), 1);
        assert_eq!(all.entries()[0].source, None);
        assert_eq!(all.added, ["/again.yaml"]);
    }

    /// Two k3s files, then a broken one: what was added before still loads, and each refusal has its reason.
    #[test]
    fn loads_without_the_added_files_it_refuses() {
        let dir = std::env::temp_dir().join(format!("binnacle-kubeconfigs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, text: &str| {
            let path = dir.join(name);
            std::fs::write(&path, text).unwrap();
            path.to_string_lossy().into_owned()
        };
        let k3s = |server: &str| {
            format!(
                r#"
clusters: [{{ name: default, cluster: {{ server: "{server}" }} }}]
contexts: [{{ name: default, context: {{ cluster: default, user: default }} }}]
users: [{{ name: default, user: {{ token: "{server}" }} }}]
"#
            )
        };
        let paths = [
            write("prod.yaml", &k3s("https://prod.example")),
            write("lab.yaml", &k3s("https://lab.example")),
            write("broken.yaml", "{ not yaml"),
        ];

        let all = Kubeconfigs::with_added(Kubeconfig::default(), &paths);
        std::fs::remove_dir_all(&dir).unwrap();

        let entries = all.entries();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].server.as_deref(), Some("https://prod.example"));
        assert_eq!(entries[0].source.as_ref(), Some(&paths[0]));
        assert_eq!(all.added, paths[..1]);
        assert_eq!(all.refused.len(), 2);
        assert_eq!(all.refused[0].path, paths[1]);
        for kind in ["cluster", "user"] {
            let clash = format!(r#"the {kind} "default" differently"#);
            assert!(all.refused[0].reason.contains(&clash), "{:?}", all.refused);
        }
        assert_eq!(all.refused[1].path, paths[2]);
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
        let all =
            Kubeconfigs::with_added(Kubeconfig::default(), &["/nonexistent/kubeconfig".into()]);
        assert!(all.added.is_empty() && all.refused.is_empty());
    }
}
