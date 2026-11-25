use kube::client::AuthError;
use kube::config::{ExecInteractiveMode, KubeConfigOptions, Kubeconfig};
use kube::{Client, Config};

/// Connection settings the user overrides for one context. The app stores them in its config directory and never
/// writes them to the kubeconfig.
#[derive(Debug, Default, Clone, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
    /// A PEM file that replaces the CA of the kubeconfig cluster.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub certificate_authority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tls_server_name: Option<String>,
    /// Only the connection: a read timeout would also cut the watches, which stay quiet for minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connect_timeout_seconds: Option<u64>,
}

/// Who the requests of a context act as, as `--as` and `--as-group` set it. The default acts as the kubeconfig user.
#[derive(Debug, Default, Clone, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Impersonation {
    /// A user, or a service account as `system:serviceaccount:<namespace>:<name>`.
    pub user: String,
    #[serde(default)]
    pub groups: Vec<String>,
}

/// Why the app could not reach a context.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ConnectError {
    /// The exec credential plugin failed, for example on an expired login; `message` is what it printed on stderr.
    /// Connecting again runs the plugin again.
    Login {
        message: String,
    },
    Failed {
        message: String,
    },
    /// The object changed on the cluster since the app read it, so the write was refused.
    Conflict {
        message: String,
    },
    /// The write changes fields that other field managers own; a forced apply takes them.
    FieldConflict {
        message: String,
        fields: Vec<crate::actions::ForeignField>,
    },
}

impl<E: std::error::Error + 'static> From<E> for ConnectError {
    fn from(error: E) -> Self {
        let plugin_failure =
            std::iter::successors(Some(&error as &(dyn std::error::Error + 'static)), |e| {
                e.source()
            })
            .find_map(|e| match e.downcast_ref::<AuthError>() {
                Some(AuthError::AuthExecRun { out, .. }) => Some(out),
                _ => None,
            });
        match plugin_failure {
            Some(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
                let message = if stderr.is_empty() {
                    format!("the exec credential plugin exited with {}", out.status)
                } else {
                    stderr
                };
                ConnectError::Login { message }
            }
            None => ConnectError::Failed {
                message: error.to_string(),
            },
        }
    }
}

/// A client for `context` from the kubeconfig with the user's overrides on top. It runs the exec credential plugin of
/// the context user, if any, and runs it again whenever the credential it returned expires.
pub async fn client(
    kubeconfig: &Kubeconfig,
    context: &str,
    overrides: &ConnectionOverride,
) -> Result<Client, ConnectError> {
    client_as(kubeconfig, context, overrides, None).await
}

/// `client`, acting as `impersonation` when given.
pub async fn client_as(
    kubeconfig: &Kubeconfig,
    context: &str,
    overrides: &ConnectionOverride,
    impersonation: Option<&Impersonation>,
) -> Result<Client, ConnectError> {
    let mut kubeconfig = kubeconfig.clone();
    let cluster_name = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .and_then(|named| Some(named.context.as_ref()?.cluster.clone()));
    if let Some(cluster) = kubeconfig
        .clusters
        .iter_mut()
        .find(|named| Some(&named.name) == cluster_name.as_ref())
        .and_then(|named| named.cluster.as_mut())
    {
        if overrides.certificate_authority.is_some() {
            cluster.certificate_authority = overrides.certificate_authority.clone();
            cluster.certificate_authority_data = None;
        }
        cluster.proxy_url = overrides.proxy_url.clone().or(cluster.proxy_url.take());
        cluster.tls_server_name = overrides
            .tls_server_name
            .clone()
            .or(cluster.tls_server_name.take());
    }
    let options = KubeConfigOptions {
        context: Some(context.into()),
        ..Default::default()
    };
    let mut config = Config::from_custom_kubeconfig(kubeconfig, &options).await?;
    if let Some(seconds) = overrides.connect_timeout_seconds {
        config.connect_timeout = Some(std::time::Duration::from_secs(seconds));
    }
    if let Some(Impersonation { user, groups }) = impersonation {
        config.auth_info.impersonate = Some(user.clone());
        config.auth_info.impersonate_groups =
            Some(groups.clone()).filter(|groups| !groups.is_empty());
    }
    // A desktop app has no terminal for the plugin; a non-interactive plugin also gets its stderr captured, which is
    // what the user reads when the login has expired.
    if let Some(exec) = config.auth_info.exec.as_mut() {
        exec.interactive_mode = Some(ExecInteractiveMode::Never);
    }
    // The exec plugin blocks until it returns, which can take as long as a login in the browser.
    Ok(tokio::task::spawn_blocking(move || Client::try_from(config)).await??)
}
