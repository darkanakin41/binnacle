//! What the user may do, from the API server's own answer rather than from reading RBAC objects.
use kube::Client;
use serde_json::{Value, json};

use crate::{ConnectError, Kind};

/// Whether the user may list each of `kinds` in `namespace`, in the same order, from one SelfSubjectRulesReview.
/// The rules cover the cluster roles bound to the user and the roles bound in `namespace`.
pub async fn list_allowed(
    client: &Client,
    namespace: &str,
    kinds: &[Kind],
) -> Result<Vec<bool>, ConnectError> {
    let review = json!({
        "apiVersion": "authorization.k8s.io/v1",
        "kind": "SelfSubjectRulesReview",
        "spec": { "namespace": namespace },
    });
    let request = http::Request::post("/apis/authorization.k8s.io/v1/selfsubjectrulesreviews")
        .header(http::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&review)?)?;
    let review: Value = client.request(request).await?;
    let status = &review["status"];
    let rules = status["resourceRules"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    // shortcut: an incomplete review (a webhook authorizer, as on EKS) locks nothing rather than one review per kind;
    // send SelfSubjectAccessReviews for the unmatched kinds if users miss the locks there.
    let incomplete = status["incomplete"].as_bool().unwrap_or(false);
    Ok(kinds
        .iter()
        .map(|kind| incomplete || allows_list(&rules, &kind.resource.group, &kind.resource.plural))
        .collect())
}

fn allows_list(rules: &[Value], group: &str, plural: &str) -> bool {
    let has = |rule: &Value, field: &str, wanted: &str| {
        rule[field]
            .as_array()
            .is_some_and(|values| values.iter().any(|value| value == "*" || value == wanted))
    };
    rules.iter().any(|rule| {
        // A rule limited to resourceNames does not allow a list.
        let named = rule["resourceNames"]
            .as_array()
            .is_some_and(|names| !names.is_empty());
        !named
            && has(rule, "verbs", "list")
            && has(rule, "apiGroups", group)
            && has(rule, "resources", plural)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_a_list_granted_by_name_or_wildcard_only() {
        let rules = [
            json!({ "verbs": ["get", "list"], "apiGroups": [""], "resources": ["pods"] }),
            json!({ "verbs": ["*"], "apiGroups": ["apps"], "resources": ["*"] }),
            json!({ "verbs": ["list"], "apiGroups": [""], "resources": ["secrets"], "resourceNames": ["one"] }),
            json!({ "verbs": ["get"], "apiGroups": [""], "resources": ["configmaps"] }),
        ];

        assert!(allows_list(&rules, "", "pods"));
        assert!(allows_list(&rules, "apps", "deployments"));
        assert!(!allows_list(&rules, "", "secrets"));
        assert!(!allows_list(&rules, "", "configmaps"));
        assert!(!allows_list(&rules, "batch", "jobs"));
    }
}
