//! The access reviews of each context, kept until the context connects again.
use std::collections::HashMap;
use std::sync::Mutex;

use binnacle_kube::access::Rules;
use binnacle_kube::{ConnectError, WatchManager};
use serde_json::{Value, json};
use tauri::State;

#[derive(Default)]
pub struct Reviews {
    /// By (context, namespace).
    rules: Mutex<HashMap<(String, String), Rules>>,
    /// By (context, the check as `can_i` names it), with the namespace in the check.
    verdicts: Mutex<HashMap<(String, String), Value>>,
}

impl Reviews {
    /// The rules of the user in `namespace`, from the cache or one SelfSubjectRulesReview.
    pub async fn rules(
        &self,
        watches: &WatchManager,
        context: &str,
        namespace: &str,
    ) -> Result<Rules, ConnectError> {
        let key = (context.to_string(), namespace.to_string());
        if let Some(rules) = self.rules.lock().unwrap().get(&key) {
            return Ok(rules.clone());
        }
        let rules = Rules::review(&watches.client(context).await?, namespace).await?;
        self.rules.lock().unwrap().insert(key, rules.clone());
        Ok(rules)
    }

    /// Drops the reviews of `context`, so a role granted or revoked since shows after a reconnect.
    // shortcut: views already open keep their answer until they open again; tell them when users miss it.
    pub fn forget(&self, context: &str) {
        self.rules
            .lock()
            .unwrap()
            .retain(|(of, _), _| of != context);
        self.verdicts
            .lock()
            .unwrap()
            .retain(|(of, _), _| of != context);
    }
}

/// Whether the user may `verb` the object `name` of the `group`/`kind` of a context (every object when empty), or its
/// `subresource` (none when empty), in `namespace` (empty for a cluster-scoped kind), from one
/// SelfSubjectAccessReview: `{allowed, reason, plural}`, the plural naming the resource as `kubectl auth can-i` does.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn can_i(
    watches: State<'_, WatchManager>,
    reviews: State<'_, Reviews>,
    context: String,
    verb: String,
    group: String,
    kind: String,
    subresource: String,
    namespace: String,
    name: String,
) -> Result<Value, ConnectError> {
    let served = crate::served(&watches, &context, &group, &kind).await?;
    let plural = &served.resource.plural;
    let key = (
        context.clone(),
        format!("{verb} {group}/{plural}/{subresource} {namespace}/{name}"),
    );
    if let Some(verdict) = reviews.verdicts.lock().unwrap().get(&key) {
        return Ok(verdict.clone());
    }
    let client = watches.client(&context).await?;
    let verdict =
        binnacle_kube::access::can_i(&client, &verb, &served, &subresource, &namespace, &name)
            .await?;
    let verdict = json!({ "allowed": verdict.allowed, "reason": verdict.reason, "plural": plural });
    reviews
        .verdicts
        .lock()
        .unwrap()
        .insert(key, verdict.clone());
    Ok(verdict)
}

/// What the user can do in `namespace` of a context, a line per common task, from the cached SelfSubjectRulesReview.
#[tauri::command]
pub async fn permission_summary(
    watches: State<'_, WatchManager>,
    reviews: State<'_, Reviews>,
    context: String,
    namespace: String,
) -> Result<binnacle_kube::access::Summary, ConnectError> {
    Ok(reviews
        .rules(&watches, &context, &namespace)
        .await?
        .summary())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgets_the_verdicts_of_one_context_only() {
        let reviews = Reviews::default();
        for context in ["a", "b"] {
            reviews
                .verdicts
                .lock()
                .unwrap()
                .insert((context.into(), "delete /pods default/x".into()), json!({}));
        }
        reviews.forget("a");
        let verdicts = reviews.verdicts.lock().unwrap();
        assert_eq!(verdicts.len(), 1);
        assert!(verdicts.contains_key(&("b".into(), "delete /pods default/x".into())));
    }
}
