//! What the user may do, from the API server's own answer rather than from reading RBAC objects.
use kube::Client;
use serde_json::{Value, json};

use crate::{ConnectError, Kind};

/// The rules a SelfSubjectRulesReview returns for one namespace: the cluster roles bound to the user and the roles
/// bound in that namespace.
#[derive(Debug, Clone)]
pub struct Rules {
    rules: Vec<Value>,
    incomplete: bool,
}

impl Rules {
    pub async fn review(client: &Client, namespace: &str) -> Result<Self, ConnectError> {
        let review = post_review(
            client,
            "selfsubjectrulesreviews",
            json!({ "kind": "SelfSubjectRulesReview", "spec": { "namespace": namespace } }),
        )
        .await?;
        let status = &review["status"];
        Ok(Self {
            rules: status["resourceRules"]
                .as_array()
                .cloned()
                .unwrap_or_default(),
            incomplete: status["incomplete"].as_bool().unwrap_or(false),
        })
    }

    /// Whether the rules allow `verb` on every object of `plural` in the API `group`.
    // shortcut: an incomplete review (a webhook authorizer, as on EKS) allows everything rather than one review per
    // kind; send SelfSubjectAccessReviews for the unmatched kinds if users miss the locks there.
    pub fn allows(&self, verb: &str, group: &str, plural: &str) -> bool {
        self.incomplete || allows(&self.rules, verb, group, plural)
    }
}

/// Whether the user may list each of `kinds` in `namespace`, in the same order, from one SelfSubjectRulesReview.
pub async fn list_allowed(
    client: &Client,
    namespace: &str,
    kinds: &[Kind],
) -> Result<Vec<bool>, ConnectError> {
    let rules = Rules::review(client, namespace).await?;
    Ok(kinds
        .iter()
        .map(|kind| rules.allows("list", &kind.resource.group, &kind.resource.plural))
        .collect())
}

/// The answer of a SelfSubjectAccessReview. `reason` is the authorizer's, often empty on a denial.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Verdict {
    pub allowed: bool,
    pub reason: String,
}

/// Whether the user may `verb` the object `name` of `kind` (every object when empty) in `namespace` (ignored for a
/// cluster-scoped kind), or its `subresource` (such as `exec`, none when empty), from one SelfSubjectAccessReview.
pub async fn can_i(
    client: &Client,
    verb: &str,
    kind: &Kind,
    subresource: &str,
    namespace: &str,
    name: &str,
) -> Result<Verdict, ConnectError> {
    let attributes = json!({
        "verb": verb,
        "group": kind.resource.group,
        "resource": kind.resource.plural,
        "subresource": subresource,
        "namespace": if kind.namespaced { namespace } else { "" },
        "name": name,
    });
    let review = post_review(
        client,
        "selfsubjectaccessreviews",
        json!({ "kind": "SelfSubjectAccessReview", "spec": { "resourceAttributes": attributes } }),
    )
    .await?;
    let status = &review["status"];
    Ok(Verdict {
        allowed: status["allowed"].as_bool().unwrap_or(false),
        reason: status["reason"].as_str().unwrap_or_default().into(),
    })
}

async fn post_review(
    client: &Client,
    plural: &str,
    mut review: Value,
) -> Result<Value, ConnectError> {
    review["apiVersion"] = "authorization.k8s.io/v1".into();
    let request = http::Request::post(format!("/apis/authorization.k8s.io/v1/{plural}"))
        .header(http::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&review)?)?;
    Ok(client.request(request).await?)
}

fn allows(rules: &[Value], verb: &str, group: &str, plural: &str) -> bool {
    let has = |rule: &Value, field: &str, wanted: &str| {
        rule[field]
            .as_array()
            .is_some_and(|values| values.iter().any(|value| value == "*" || value == wanted))
    };
    rules.iter().any(|rule| {
        // A rule limited to resourceNames does not allow a verb on every object.
        let named = rule["resourceNames"]
            .as_array()
            .is_some_and(|names| !names.is_empty());
        !named
            && has(rule, "verbs", verb)
            && has(rule, "apiGroups", group)
            && has(rule, "resources", plural)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_a_verb_granted_by_name_or_wildcard_only() {
        let rules = [
            json!({ "verbs": ["get", "list"], "apiGroups": [""], "resources": ["pods"] }),
            json!({ "verbs": ["*"], "apiGroups": ["apps"], "resources": ["*"] }),
            json!({ "verbs": ["list"], "apiGroups": [""], "resources": ["secrets"], "resourceNames": ["one"] }),
            json!({ "verbs": ["get"], "apiGroups": [""], "resources": ["configmaps"] }),
        ];

        assert!(allows(&rules, "list", "", "pods"));
        assert!(!allows(&rules, "delete", "", "pods"));
        assert!(allows(&rules, "list", "apps", "deployments"));
        assert!(allows(&rules, "update", "apps", "deployments"));
        assert!(!allows(&rules, "list", "", "secrets"));
        assert!(!allows(&rules, "list", "", "configmaps"));
        assert!(!allows(&rules, "list", "batch", "jobs"));
    }

    #[test]
    fn an_incomplete_review_allows_everything() {
        let rules = Rules {
            rules: Vec::new(),
            incomplete: true,
        };
        assert!(rules.allows("list", "", "secrets"));
    }
}
