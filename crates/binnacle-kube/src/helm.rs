//! Helm releases, through the `helm` binary and its JSON output: Rust has no Helm SDK. Its output is parsed into the
//! types below and never run or interpreted otherwise.
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{ConnectError, ConnectionOverride, Impersonation};

/// An upgrade may pull its chart from a repository first.
const TIMEOUT: Duration = Duration::from_secs(300);

/// A release as `helm list` shows it.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Release {
    pub name: String,
    pub namespace: String,
    /// A number, as text in `helm list`.
    pub revision: String,
    pub updated: String,
    pub status: String,
    /// The chart name and version, such as `grafana-8.5.0`.
    pub chart: String,
    pub app_version: String,
}

/// One revision of a release, as `helm history` shows it.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Revision {
    pub revision: u32,
    pub updated: String,
    pub status: String,
    pub chart: String,
    pub app_version: String,
    pub description: String,
}

/// The `helm` of one context: the kubeconfig and the context are passed on each run, so helm never reads another.
pub struct Helm {
    /// A path, or a name looked up on the PATH.
    pub binary: String,
    /// The `KUBECONFIG` value helm reads: the same files as the app, in the same order.
    pub kubeconfig: OsString,
    pub context: String,
    pub overrides: ConnectionOverride,
    /// Who the open cluster impersonates, passed as `--kube-as-user` and `--kube-as-group`.
    pub impersonation: Option<Impersonation>,
}

/// The kubeconfig files the app reads, as a `KUBECONFIG` value: `KUBECONFIG` or `~/.kube/config`, then the `added`
/// files. Helm skips the paths that do not exist, as the app does.
pub fn kubeconfig_env(added: &[String]) -> OsString {
    let first: Vec<PathBuf> = match std::env::var_os("KUBECONFIG") {
        Some(value) if !value.is_empty() => std::env::split_paths(&value).collect(),
        _ => std::env::home_dir()
            .map(|home| home.join(".kube").join("config"))
            .into_iter()
            .collect(),
    };
    std::env::join_paths(first.into_iter().chain(added.iter().map(PathBuf::from)))
        .unwrap_or_default()
}

impl Helm {
    /// Every release of the cluster, in any status.
    pub async fn list(&self) -> Result<Vec<Release>, ConnectError> {
        json(
            &self
                .run(
                    &["list"],
                    &["--all-namespaces", "--max=0", "--output=json"],
                    &[],
                    None,
                )
                .await?,
        )
    }

    /// The values the user gave the release, as YAML; empty for none, which helm prints as `null`.
    pub async fn values(&self, namespace: &str, name: &str) -> Result<String, ConnectError> {
        let flags = [format!("--namespace={namespace}"), "--output=yaml".into()];
        let output = self.run(&["get", "values"], &flags, &[name], None).await?;
        let values = String::from_utf8_lossy(&output);
        Ok(if values.trim() == "null" {
            String::new()
        } else {
            values.into_owned()
        })
    }

    /// The revisions of the release, oldest first.
    pub async fn history(
        &self,
        namespace: &str,
        name: &str,
    ) -> Result<Vec<Revision>, ConnectError> {
        let flags = [format!("--namespace={namespace}"), "--output=json".into()];
        json(&self.run(&["history"], &flags, &[name], None).await?)
    }

    /// Upgrades the release to `chart` (a repository chart, a path or an OCI reference) at `version`, or the latest
    /// when empty, with `values` as YAML in place of the values it had.
    pub async fn upgrade(
        &self,
        namespace: &str,
        name: &str,
        chart: &str,
        version: &str,
        values: &str,
    ) -> Result<(), ConnectError> {
        let mut flags = vec![format!("--namespace={namespace}"), "--values=-".into()];
        if !version.trim().is_empty() {
            flags.push(format!("--version={}", version.trim()));
        }
        self.run(&["upgrade"], &flags, &[name, chart.trim()], Some(values))
            .await
            .map(drop)
    }

    /// Rolls the release back to `revision`, which makes a new revision.
    pub async fn rollback(
        &self,
        namespace: &str,
        name: &str,
        revision: u32,
    ) -> Result<(), ConnectError> {
        let flags = [format!("--namespace={namespace}")];
        self.run(&["rollback"], &flags, &[name, &revision.to_string()], None)
            .await
            .map(drop)
    }

    /// Runs helm with its arguments as a list, no shell, and returns what it printed. `names` come after `--`, so a
    /// name from the cluster or the user never reads as a flag.
    async fn run(
        &self,
        command: &[&str],
        flags: &[impl AsRef<std::ffi::OsStr>],
        names: &[&str],
        input: Option<&str>,
    ) -> Result<Vec<u8>, ConnectError> {
        let mut helm = tokio::process::Command::new(&self.binary);
        helm.args(command)
            .arg(format!("--kube-context={}", self.context))
            .args(flags);
        if let Some(ca) = &self.overrides.certificate_authority {
            helm.arg(format!("--kube-ca-file={ca}"));
        }
        if let Some(server_name) = &self.overrides.tls_server_name {
            helm.arg(format!("--kube-tls-server-name={server_name}"));
        }
        if let Some(Impersonation { user, groups }) = &self.impersonation {
            helm.arg(format!("--kube-as-user={user}"));
            helm.args(
                groups
                    .iter()
                    .map(|group| format!("--kube-as-group={group}")),
            );
        }
        if let Some(proxy) = &self.overrides.proxy_url {
            helm.env("HTTPS_PROXY", proxy).env("HTTP_PROXY", proxy);
        }
        helm.arg("--")
            .args(names)
            .env("KUBECONFIG", &self.kubeconfig)
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // A GUI app on Windows would otherwise flash a console window for each run.
        #[cfg(windows)]
        helm.creation_flags(0x0800_0000);
        let mut child = helm.spawn().map_err(|error| ConnectError::Failed {
            message: if error.kind() == std::io::ErrorKind::NotFound {
                format!(
                    "Helm was not found at \"{}\". Install Helm, or set the path of its binary in Settings > Clusters > Helm.",
                    self.binary
                )
            } else {
                format!("Helm at \"{}\" did not start: {error}", self.binary)
            },
        })?;
        if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
            stdin.write_all(input.as_bytes()).await?;
        }
        let output = tokio::time::timeout(TIMEOUT, child.wait_with_output())
            .await
            .map_err(|_| ConnectError::Failed {
                message: format!(
                    "helm {} did not finish within {} s",
                    command.join(" "),
                    TIMEOUT.as_secs()
                ),
            })??;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let stderr = stderr.trim();
            return Err(ConnectError::Failed {
                message: match stderr.strip_prefix("Error: ").unwrap_or(stderr) {
                    "" => format!("helm {} exited with {}", command.join(" "), output.status),
                    message => message.to_string(),
                },
            });
        }
        Ok(output.stdout)
    }
}

fn json<T: serde::de::DeserializeOwned>(output: &[u8]) -> Result<T, ConnectError> {
    serde_json::from_slice(output).map_err(|error| ConnectError::Failed {
        message: format!("helm answered something the app cannot read: {error}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_releases_and_revisions_as_helm_prints_them() {
        let releases: Vec<Release> = json(br#"[{"name":"demo","namespace":"default","revision":"2","updated":"2026-11-23 23:15:32.7 +0100 CET","status":"deployed","chart":"demo-0.1.0","app_version":"1.16.0"}]"#).unwrap();
        assert_eq!(
            (
                releases[0].revision.as_str(),
                releases[0].app_version.as_str()
            ),
            ("2", "1.16.0")
        );
        let shown = serde_json::to_value(&releases[0]).unwrap();
        assert_eq!(shown["appVersion"], "1.16.0");
        let history: Vec<Revision> = json(br#"[{"revision":1,"updated":"2026-11-23T23:15:32+01:00","status":"superseded","chart":"demo-0.1.0","app_version":"1.16.0","description":"Install complete"}]"#).unwrap();
        assert_eq!(
            (history[0].revision, history[0].description.as_str()),
            (1, "Install complete")
        );
        assert!(json::<Vec<Release>>(b"Error: nope").is_err());
    }

    #[tokio::test]
    async fn a_missing_binary_says_where_to_set_it() {
        let helm = Helm {
            binary: "/nowhere/helm".into(),
            kubeconfig: OsString::new(),
            context: "lab".into(),
            overrides: ConnectionOverride::default(),
            impersonation: None,
        };
        let Err(ConnectError::Failed { message }) = helm.list().await else {
            panic!("listed without helm");
        };
        assert!(
            message.starts_with("Helm was not found at \"/nowhere/helm\""),
            "{message}"
        );
        assert!(message.contains("Settings > Clusters > Helm"), "{message}");
    }

    #[test]
    fn helm_reads_the_kubeconfig_files_of_the_app_in_order() {
        let paths: Vec<_> =
            std::env::split_paths(&kubeconfig_env(&["/added/one".into()])).collect();
        assert_eq!(paths.last().unwrap(), &PathBuf::from("/added/one"));
        assert!(paths.len() >= 2, "{paths:?}");
    }
}
