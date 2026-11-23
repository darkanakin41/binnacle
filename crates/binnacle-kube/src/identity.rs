//! Who the requests of a context act as, from the API server's own answer.
use kube::Client;
use serde_json::{Value, json};

use crate::ConnectError;

/// The user and groups a context acts as, and whether the app impersonates them.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Identity {
    pub user: String,
    pub groups: Vec<String>,
    pub impersonated: bool,
}

/// The user and groups the API server authenticated `client` as, from one SelfSubjectReview; None when the cluster does
/// not serve it (Kubernetes before 1.28). An impersonating client gets the impersonated user, or the refusal.
pub async fn review(client: &Client) -> Result<Option<(String, Vec<String>)>, ConnectError> {
    let body = json!({ "apiVersion": "authentication.k8s.io/v1", "kind": "SelfSubjectReview" });
    let request = http::Request::post("/apis/authentication.k8s.io/v1/selfsubjectreviews")
        .header(http::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&body)?)?;
    let review: Value = match client.request(request).await {
        Err(kube::Error::Api(status)) if status.is_not_found() => return Ok(None),
        review => review?,
    };
    let info = &review["status"]["userInfo"];
    let groups = info["groups"].as_array().into_iter().flatten();
    Ok(Some((
        info["username"].as_str().unwrap_or_default().into(),
        groups.filter_map(Value::as_str).map(Into::into).collect(),
    )))
}
