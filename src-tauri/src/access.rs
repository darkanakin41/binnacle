//! The access reviews of each context, kept until the context connects again.
use std::collections::HashMap;
use std::sync::Mutex;

use binnacle_kube::access::Rules;
use binnacle_kube::{Client, ConnectError, WatchManager};
use serde_json::{Value, json};
use tauri::State;

/// Answers by (context, question), each with the identity epoch of the context it was asked in.
type Cache<V> = Mutex<HashMap<(String, String), (u64, V)>>;

#[derive(Default)]
pub struct Reviews {
    /// The question is the namespace.
    rules: Cache<Rules>,
    /// The question is the check as `can_i` names it, with the namespace in the check.
    verdicts: Cache<Value>,
}

/// The answer to `key` from `cache`, else from `ask` and kept. An answer asked as an identity the user left since is
/// neither kept nor returned: `ask` runs again as the identity of the context now.
async fn cached<V: Clone, F: Future<Output = Result<V, ConnectError>>>(
    cache: &Cache<V>,
    watches: &WatchManager,
    key: (String, String),
    ask: impl Fn(Client) -> F,
) -> Result<V, ConnectError> {
    let context = key.0.clone();
    loop {
        if let Some((epoch, answer)) = cache.lock().unwrap().get(&key)
            && *epoch == watches.identity_epoch(&context)
        {
            return Ok(answer.clone());
        }
        let (epoch, client) = watches.epoch_client(&context).await?;
        let answer = ask(client).await?;
        // Compared and kept under one lock, so no answer of the old identity is kept once the epoch moved on.
        let mut cache = cache.lock().unwrap();
        if watches.identity_epoch(&context) == epoch {
            cache.insert(key, (epoch, answer.clone()));
            return Ok(answer);
        }
    }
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
        cached(&self.rules, watches, key, |client| async move {
            Rules::review(&client, namespace).await
        })
        .await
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
    let (verb, served, subresource, namespace, name) =
        (&verb, &served, &subresource, &namespace, &name);
    cached(&reviews.verdicts, &watches, key, |client| async move {
        let verdict =
            binnacle_kube::access::can_i(&client, verb, served, subresource, namespace, name)
                .await?;
        Ok(json!({ "allowed": verdict.allowed, "reason": verdict.reason, "plural": plural }))
    })
    .await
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
            reviews.verdicts.lock().unwrap().insert(
                (context.into(), "delete /pods default/x".into()),
                (0, json!({})),
            );
        }
        reviews.forget("a");
        let verdicts = reviews.verdicts.lock().unwrap();
        assert_eq!(verdicts.len(), 1);
        assert!(verdicts.contains_key(&("b".into(), "delete /pods default/x".into())));
    }

    #[test]
    fn drops_a_verdict_answered_as_the_identity_the_user_left() {
        let kubeconfig = binnacle_kube::Kubeconfig::from_yaml(
            "clusters: [{name: lab, cluster: {server: 'https://127.0.0.1:1'}}]\n\
             users: [{name: admin, user: {token: secret}}]\n\
             contexts: [{name: lab, context: {cluster: lab, user: admin}}]\n",
        )
        .unwrap();
        let watches = WatchManager::new(kubeconfig, HashMap::new(), Default::default());
        let reviews = Reviews::default();
        let key = ("lab".to_string(), "get /pods default/x".to_string());
        let asked = Mutex::new(0);

        let verdict = tauri::async_runtime::block_on(cached(
            &reviews.verdicts,
            &watches,
            key.clone(),
            |_| async {
                *asked.lock().unwrap() += 1;
                if *asked.lock().unwrap() == 1 {
                    // The user changes the identity while the first review is on its way.
                    watches.impersonate("lab", None).await?;
                    return Ok(json!("old identity"));
                }
                Ok(json!("new identity"))
            },
        ))
        .unwrap();

        assert_eq!(verdict, json!("new identity"));
        assert_eq!(
            reviews.verdicts.lock().unwrap()[&key],
            (1, json!("new identity"))
        );
    }
}
