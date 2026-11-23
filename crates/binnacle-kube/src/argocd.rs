//! Argo CD's own API, at the URL Settings > Clusters gives, with a token the app keeps in the OS keychain: what differs
//! from Git, the sync history and the rollback of an Application. Argo CD projects and roles apply, not Kubernetes RBAC
//! (argo-cd v3.6.2, server/application/application.go `ManagedResources`, `Get` and `Rollback`).
use kube::{Client, Config};
use serde_json::{Value, json};

use crate::ConnectError;

/// A resource whose live state differs from the one Argo CD renders from Git. `desired` is null for a resource Argo CD
/// would delete, `live` for one it would create.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Difference {
    pub group: String,
    pub kind: String,
    pub namespace: String,
    pub name: String,
    pub desired: Value,
    pub live: Value,
}

/// A client of the Argo CD API at `url`, which sends `token` with each request. The token leaves only for that URL, so
/// plain HTTP is refused unless the server is this computer, as through a port-forward.
pub fn server(url: &str, token: String) -> Result<Client, ConnectError> {
    let invalid = |why: &str| ConnectError::Failed {
        message: format!("The Argo CD API URL {why}."),
    };
    let uri: http::Uri = url
        .trim_end_matches('/')
        .parse()
        .map_err(|_| invalid("is not a URL"))?;
    let authority = uri.authority().ok_or_else(|| invalid("names no host"))?;
    if authority.as_str().contains('@') {
        return Err(invalid("must not hold a user name or password"));
    }
    if uri.query().is_some() {
        return Err(invalid("must not hold a query"));
    }
    let host = authority.host().trim_matches(['[', ']']);
    let loopback = host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    match uri.scheme_str() {
        Some("https") => {}
        Some("http") if loopback => {}
        Some("http") => return Err(invalid("must use https, unless it is on this computer")),
        _ => return Err(invalid("must start with https://")),
    }
    let mut config = Config::new(uri);
    config.auth_info.token = Some(token.into());
    Ok(Client::try_from(config)?)
}

/// The resources of the Application whose live state differs from Git, as Argo CD compared them last. Each side is the
/// one Argo CD shows: the live state normalized, against what the live state would be after a sync.
pub async fn diff(
    server: &Client,
    namespace: &str,
    name: &str,
) -> Result<Vec<Difference>, ConnectError> {
    let answer = call(
        server,
        http::Method::GET,
        &application(name, "/managed-resources", namespace),
        None,
    )
    .await?;
    Ok(answer["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["modified"] == true)
        .map(|item| {
            let state = |preferred: &str, fallback: &str| {
                let text = item[preferred]
                    .as_str()
                    .filter(|text| !text.is_empty())
                    .or(item[fallback].as_str())
                    .unwrap_or("null");
                serde_json::from_str(text).unwrap_or(Value::Null)
            };
            let text = |key: &str| item[key].as_str().unwrap_or_default().to_owned();
            Difference {
                group: text("group"),
                kind: text("kind"),
                namespace: text("namespace"),
                name: text("name"),
                desired: state("predictedLiveState", "targetState"),
                live: state("normalizedLiveState", "liveState"),
            }
        })
        .collect())
}

/// The syncs of the Application, newest first, as Argo CD keeps them in `status.history`: each with its `id`, which
/// a rollback names, its `revision` and its `deployedAt`.
pub async fn history(
    server: &Client,
    namespace: &str,
    name: &str,
) -> Result<Vec<Value>, ConnectError> {
    let application = call(
        server,
        http::Method::GET,
        &application(name, "", namespace),
        None,
    )
    .await?;
    let mut history = application["status"]["history"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    history.reverse();
    Ok(history)
}

/// Has Argo CD sync the Application to the revision of the history entry `id` again. Argo CD refuses it while
/// automated sync is on.
pub async fn rollback(
    server: &Client,
    namespace: &str,
    name: &str,
    id: i64,
) -> Result<(), ConnectError> {
    let body = json!({ "name": name, "appNamespace": namespace, "id": id });
    call(
        server,
        http::Method::POST,
        &application(name, "/rollback", namespace),
        Some(body),
    )
    .await?;
    Ok(())
}

/// The path of `call` on the Application, its name and namespace encoded so neither can reach another path.
fn application(name: &str, call: &str, namespace: &str) -> String {
    let encode = |part: &str| form_urlencoded::byte_serialize(part.as_bytes()).collect::<String>();
    format!(
        "/api/v1/applications/{}{call}?appNamespace={}",
        encode(name),
        encode(namespace)
    )
}

/// The JSON answer of the API call, or the message of the error Argo CD answered with.
pub async fn call(
    server: &Client,
    method: http::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, ConnectError> {
    let request = http::Request::builder()
        .method(method)
        .uri(path)
        .header(http::header::CONTENT_TYPE, "application/json")
        .body(
            body.map(|body| body.to_string().into_bytes())
                .unwrap_or_default(),
        )
        .map_err(kube::Error::HttpError)?;
    server.request(request).await.map_err(|error| match error {
        // Argo CD answers an error as `{"error", "code", "message"}`, which reads as a Kubernetes Status.
        kube::Error::Api(status) if !status.message.is_empty() => ConnectError::Failed {
            message: format!("Argo CD: {}", status.message),
        },
        error => error.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refusal(url: &str) -> String {
        match server(url, "t".into()) {
            Err(ConnectError::Failed { message }) => message,
            Err(other) => panic!("{url} is refused, not {other:?}"),
            Ok(_) => panic!("{url} is refused"),
        }
    }

    #[tokio::test]
    async fn the_token_goes_only_to_https_or_this_computer() {
        for url in [
            "https://argocd.example.com",
            "https://argocd.example.com/argocd/",
            "http://127.0.0.1:8080",
            "http://localhost:8080",
            "http://[::1]:8080",
        ] {
            assert!(server(url, "t".into()).is_ok(), "{url} is accepted");
        }
        assert_eq!(
            refusal("http://argocd.example.com"),
            "The Argo CD API URL must use https, unless it is on this computer."
        );
        assert_eq!(
            refusal("argocd.example.com"),
            "The Argo CD API URL must start with https://."
        );
        assert_eq!(refusal("/api/v1"), "The Argo CD API URL names no host.");
        assert_eq!(
            refusal("ftp://argocd.example.com"),
            "The Argo CD API URL must start with https://."
        );
        assert_eq!(
            refusal("https://me:secret@argocd.example.com"),
            "The Argo CD API URL must not hold a user name or password."
        );
        assert_eq!(
            refusal("https://argocd.example.com/?token=x"),
            "The Argo CD API URL must not hold a query."
        );
        assert_eq!(refusal("https://a b"), "The Argo CD API URL is not a URL.");
    }
}
