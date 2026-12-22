//! Where each environment variable and mounted file of a pod comes from, by name only: no value leaves this module.
use std::collections::{BTreeMap, BTreeSet};

use futures::future::try_join_all;
use jiff::Timestamp;
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{ApiResource, DynamicObject, GroupVersionKind};
use serde_json::Value;

use crate::detail::label_selector;
use crate::{ConnectError, eso};

/// The configuration of a pod, or of the pods a workload creates.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Origins {
    pub variables: Vec<Entry>,
    pub files: Vec<Entry>,
    /// The ConfigMaps and Secrets the entries name, in the order they first do.
    pub sources: Vec<Source>,
    /// The pods with a running container; None when the user may not list them.
    pub pods: Option<usize>,
}

/// An environment variable or a mounted file of a container.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Entry {
    pub container: String,
    /// The variable or the path; it ends in `*` for every key of a source whose keys are unknown.
    pub name: String,
    pub origin: Origin,
    /// Read once, when the container starts: a variable, or a file mounted with a `subPath`.
    pub fixed: bool,
    /// The source, or its key, does not exist.
    pub missing: bool,
    /// The pods whose container started before the last write to the source; None when the cluster does not say, or the
    /// entry is not `fixed`.
    pub older: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(untagged)]
pub enum Origin {
    /// A key of `sources[source]`, or None for all of them.
    Source { source: usize, key: Option<String> },
    /// Not from a ConfigMap or a Secret, in words.
    Other { text: String },
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// ConfigMap or Secret.
    pub kind: &'static str,
    pub name: String,
    pub access: Access,
    /// The ExternalSecret that makes the Secret.
    pub external_secret: Option<String>,
    /// When its data was last written, RFC 3339; None when the cluster does not record it.
    pub written: Option<String>,
    /// The pods that read it at the start of a container, before it was last written.
    pub older: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    Read,
    Missing,
    /// RBAC denies reading it.
    Denied,
}

/// A ConfigMap or a Secret a pod names.
type SourceRef = (&'static str, String);

/// Where a use gets its name and value from.
#[derive(Debug)]
enum From {
    Key(SourceRef, String),
    /// Every key of the source, each its own variable or file.
    Keys(SourceRef),
    Other(String),
}

/// A variable or a file as the pod spec writes it, before the keys of the sources are known.
#[derive(Debug)]
struct Use {
    container: String,
    name: Name,
    from: From,
    fixed: bool,
}

#[derive(Debug)]
enum Name {
    Variable(String),
    /// The prefix of the variables of an `envFrom`.
    Prefix(String),
    /// A file at `path` in its volume, empty for one per key, as `mount` shows it.
    File {
        mount: Mount,
        path: String,
    },
}

#[derive(Debug, Clone)]
struct Mount {
    path: String,
    sub_path: Option<String>,
    /// The subPath names a variable, so only the container knows it.
    unknown_sub_path: bool,
    /// The volume joins several sources, so a file no key gives may come from another one.
    projected: bool,
}

impl Mount {
    /// Where the container sees the file at `path` of the volume, None when the subPath leaves it out.
    fn shows(&self, path: &str) -> Option<String> {
        let mount = self.path.trim_end_matches('/');
        if self.unknown_sub_path {
            return Some(mount.to_owned());
        }
        match &self.sub_path {
            None => Some(format!("{mount}/{path}")),
            Some(sub_path) => {
                let rest = path.strip_prefix(sub_path.as_str())?;
                (rest.is_empty() || rest.starts_with('/')).then(|| format!("{mount}{rest}"))
            }
        }
    }
}

/// What the trace needs of a source.
struct Known {
    access: Access,
    keys: BTreeSet<String>,
    external_secret: Option<String>,
    written: Option<Timestamp>,
    created: Option<Timestamp>,
}

/// The origins of the configuration of the Pod `name`, or of the pods of the Deployment, StatefulSet or DaemonSet.
pub async fn read(
    client: &Client,
    kind: &str,
    namespace: &str,
    name: &str,
) -> Result<Origins, ConnectError> {
    let api = |group: &str, kind: &str| {
        let resource = ApiResource::from_gvk(&GroupVersionKind::gvk(group, "v1", kind));
        Api::<DynamicObject>::namespaced_with(client.clone(), namespace, &resource)
    };
    let (spec, pods) = if kind == "Pod" {
        let pod = api("", "Pod").get(name).await?.data;
        (pod["spec"].clone(), Some(vec![pod]))
    } else {
        let workload = api("apps", kind).get(name).await?.data;
        let pods = match label_selector(&workload["spec"]["selector"]) {
            Some(selector) => {
                let selected = ListParams::default().labels(&selector);
                match api("", "Pod").list(&selected).await {
                    Err(kube::Error::Api(status)) if status.code == 403 => None,
                    pods => Some(pods?.items.into_iter().map(|pod| pod.data).collect()),
                }
            }
            None => Some(Vec::new()),
        };
        (workload["spec"]["template"]["spec"].clone(), pods)
    };
    let mut names: Vec<SourceRef> = Vec::new();
    for used in uses(&spec) {
        if let From::Key(source, _) | From::Keys(source) = used.from
            && !names.contains(&source)
        {
            names.push(source);
        }
    }
    let known = try_join_all(names.iter().map(|(kind, name)| {
        let api = api("", kind);
        async move { known(&api, kind, name).await }
    }))
    .await?;
    let sources = names.into_iter().zip(known).collect();
    Ok(trace(&spec, sources, pods.as_deref()))
}

/// Reads a source. A Secret is listed by name rather than read, as `get` is the verb that reveals its values.
async fn known(api: &Api<DynamicObject>, kind: &str, name: &str) -> Result<Known, ConnectError> {
    let empty = |access| Known {
        access,
        keys: BTreeSet::new(),
        external_secret: None,
        written: None,
        created: None,
    };
    // The API server does not check the names in a pod spec, and no object has another one.
    let valid = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '.';
    if name.is_empty() || !name.chars().all(valid) {
        return Ok(empty(Access::Missing));
    }
    let read = if kind == "Secret" {
        let named = ListParams::default().fields(&format!("metadata.name={name}"));
        api.list(&named)
            .await
            .map(|list| list.items.into_iter().next())
    } else {
        api.get_opt(name).await
    };
    let object = match read {
        Err(kube::Error::Api(status)) if status.code == 403 => return Ok(empty(Access::Denied)),
        read => match read? {
            Some(object) => object,
            None => return Ok(empty(Access::Missing)),
        },
    };
    let keys = ["data", "binaryData"]
        .iter()
        .filter_map(|field| object.data[field].as_object())
        .flat_map(|data| data.keys().cloned())
        .collect();
    let metadata = serde_json::to_value(&object.metadata)?;
    Ok(Known {
        access: Access::Read,
        keys,
        external_secret: eso::owner(&metadata)
            .and_then(|owner| owner["name"].as_str())
            .map(str::to_owned),
        written: written(&metadata),
        created: time(&metadata["creationTimestamp"]),
    })
}

fn time(value: &Value) -> Option<Timestamp> {
    value.as_str()?.parse().ok()
}

/// When the data of a source was last written: the newest time of the field managers that own some of it.
fn written(metadata: &Value) -> Option<Timestamp> {
    items(&metadata["managedFields"])
        .filter(|entry| {
            let fields = &entry["fieldsV1"];
            !fields["f:data"].is_null() || !fields["f:binaryData"].is_null()
        })
        .filter_map(|entry| time(&entry["time"]))
        .max()
}

/// The uses of `spec`, those of its init containers first.
fn uses(spec: &Value) -> Vec<Use> {
    let containers = ["initContainers", "containers", "ephemeralContainers"];
    containers
        .iter()
        .flat_map(|field| items(&spec[field]))
        .flat_map(|container| {
            let mut uses = variables(container);
            uses.extend(files(container, spec));
            uses
        })
        .collect()
}

fn variables(container: &Value) -> Vec<Use> {
    let one = |name, from| Use {
        container: text(&container["name"]),
        name,
        from,
        fixed: true,
    };
    let from_all = items(&container["envFrom"]).filter_map(|from| {
        let source = source(from, "configMapRef", "secretRef", "name")?;
        Some(one(Name::Prefix(text(&from["prefix"])), From::Keys(source)))
    });
    let each = items(&container["env"]).map(|variable| {
        let from = &variable["valueFrom"];
        let origin = if let Some(source) = source(from, "configMapKeyRef", "secretKeyRef", "name") {
            let key = ["configMapKeyRef", "secretKeyRef"]
                .iter()
                .find_map(|field| from[field]["key"].as_str());
            From::Key(source, key.unwrap_or_default().to_owned())
        } else if from.is_object() {
            From::Other(computed(from))
        } else {
            From::Other("Set in the pod spec".into())
        };
        one(Name::Variable(text(&variable["name"])), origin)
    });
    from_all.chain(each).collect()
}

/// The source that `from` names under `config_map` or `secret`.
fn source(from: &Value, config_map: &str, secret: &str, name: &str) -> Option<SourceRef> {
    if let Some(name) = from[config_map]["name"].as_str() {
        return Some(("ConfigMap", name.to_owned()));
    }
    Some(("Secret", from[secret][name].as_str()?.to_owned()))
}

/// What Kubernetes fills in from the pod itself, in words.
fn computed(from: &Value) -> String {
    if let Some(field) = from["fieldRef"]["fieldPath"].as_str() {
        format!("Field {field} of the pod")
    } else if let Some(resource) = from["resourceFieldRef"]["resource"].as_str() {
        format!("Resource {resource} of the container")
    } else {
        "Set by Kubernetes".into()
    }
}

fn files(container: &Value, spec: &Value) -> Vec<Use> {
    let mut files = Vec::new();
    for mounted in items(&container["volumeMounts"]) {
        let Some(volume) = items(&spec["volumes"]).find(|volume| volume["name"] == mounted["name"])
        else {
            continue;
        };
        let mount = Mount {
            path: text(&mounted["mountPath"]),
            sub_path: mounted["subPath"]
                .as_str()
                .map(|path| path.trim_start_matches("./").trim_matches('/').to_owned())
                .filter(|path| !path.is_empty()),
            unknown_sub_path: mounted["subPathExpr"].is_string(),
            projected: volume["projected"].is_object(),
        };
        let fixed = mount.sub_path.is_some() || mount.unknown_sub_path;
        let mut add = |path: String, from| {
            files.push(Use {
                container: text(&container["name"]),
                name: Name::File {
                    mount: mount.clone(),
                    path,
                },
                from,
                fixed,
            })
        };
        // A projected volume names its Secrets with `name`, a Secret volume with `secretName`.
        let projected = items(&volume["projected"]["sources"]).map(|part| (part, "name"));
        for (part, name) in std::iter::once((volume, "secretName")).chain(projected) {
            if let Some(source) = source(part, "configMap", "secret", name) {
                let chosen = [&part["configMap"]["items"], &part["secret"]["items"]];
                match chosen.into_iter().find(|chosen| chosen.is_array()) {
                    Some(chosen) => items(chosen).for_each(|item| {
                        let key = text(&item["key"]);
                        add(text(&item["path"]), From::Key(source.clone(), key));
                    }),
                    None => add(String::new(), From::Keys(source)),
                }
            }
            for item in items(&part["downwardAPI"]["items"]) {
                add(text(&item["path"]), From::Other(computed(item)));
            }
            if let Some(path) = part["serviceAccountToken"]["path"].as_str() {
                add(path.to_owned(), From::Other("Service account token".into()));
            }
            if let Some(path) = part["clusterTrustBundle"]["path"].as_str() {
                add(path.to_owned(), From::Other("Cluster trust bundle".into()));
            }
        }
    }
    files
}

/// The entries of `spec` once its `sources` are read, each with the `pods` that started before its last write.
fn trace(spec: &Value, sources: Vec<(SourceRef, Known)>, pods: Option<&[Value]>) -> Origins {
    let index: BTreeMap<&SourceRef, usize> = sources
        .iter()
        .enumerate()
        .map(|(at, (name, _))| (name, at))
        .collect();
    // For each container and source, the pods that started before the write; each pod by its own spec, as during a
    // rollout some pods still run the one before.
    let mut older: BTreeMap<(String, usize), usize> = BTreeMap::new();
    let mut older_pods = vec![0; sources.len()];
    let mut running = 0;
    for pod in pods.into_iter().flatten() {
        let started = started(&pod["status"]);
        running += usize::from(!started.is_empty());
        let mut late = BTreeSet::new();
        for used in uses(&pod["spec"]).into_iter().filter(|used| used.fixed) {
            let (From::Key(source, _) | From::Keys(source)) = &used.from else {
                continue;
            };
            let Some(&at) = index.get(source) else {
                continue;
            };
            let known = &sources[at].1;
            if let (Some(started), Some(write)) = (
                started.get(&used.container),
                // A source created after the start was written after it too, whatever else is recorded.
                known.written.max(known.created),
            ) && *started < write
            {
                late.insert((used.container, at));
            }
        }
        let pods: BTreeSet<usize> = late.iter().map(|(_, at)| *at).collect();
        pods.into_iter().for_each(|at| older_pods[at] += 1);
        for use_ in late {
            *older.entry(use_).or_default() += 1;
        }
    }

    let (mut variables, mut files): (Vec<Entry>, Vec<Entry>) = (Vec::new(), Vec::new());
    for used in uses(spec) {
        let entries = if matches!(used.name, Name::File { .. }) {
            &mut files
        } else {
            &mut variables
        };
        for (name, origin) in named(&used, &sources, &index) {
            let (mut missing, mut late) = (false, None);
            if let Origin::Source { source, key } = &origin {
                let known = &sources[*source].1;
                missing = known.access == Access::Missing
                    || (known.access == Access::Read
                        && key.as_ref().is_some_and(|key| !known.keys.contains(key)));
                let count = older.get(&(used.container.clone(), *source));
                if used.fixed {
                    late = count
                        .copied()
                        .or((known.written.is_some() && running > 0).then_some(0));
                }
            }
            // The last of the same name wins, as in the container; `*` and an unknown key replace nothing.
            if !matches!(origin, Origin::Source { key: None, .. }) {
                entries.retain(|entry| entry.container != used.container || entry.name != name);
            }
            entries.push(Entry {
                container: used.container.clone(),
                name,
                origin,
                fixed: used.fixed,
                missing,
                older: late,
            });
        }
    }
    let sources = sources
        .into_iter()
        .zip(older_pods)
        .map(|(((kind, name), known), older)| Source {
            kind,
            name,
            access: known.access,
            external_secret: known.external_secret,
            written: known.written.map(|at| at.to_string()),
            older,
        })
        .collect();
    Origins {
        variables,
        files,
        sources,
        pods: pods.map(|_| running),
    }
}

/// The variables or files one use gives, one per key when it takes them all.
fn named(
    used: &Use,
    sources: &[(SourceRef, Known)],
    index: &BTreeMap<&SourceRef, usize>,
) -> Vec<(String, Origin)> {
    let shown = |key: &str| match &used.name {
        Name::Variable(name) => Some(name.clone()),
        Name::Prefix(prefix) => Some(format!("{prefix}{key}")),
        Name::File { mount, path } if path.is_empty() => mount.shows(key),
        Name::File { mount, path } => mount.shows(path),
    };
    match &used.from {
        From::Other(text) => shown("")
            .map(|name| (name, Origin::Other { text: text.clone() }))
            .into_iter()
            .collect(),
        From::Key(source, key) => {
            let key = Some(key.clone());
            let source = index[source];
            shown("")
                .map(|name| (name, Origin::Source { source, key }))
                .into_iter()
                .collect()
        }
        From::Keys(source) => {
            let source = index[source];
            let keys = &sources[source].1.keys;
            let one = |name, key| (name, Origin::Source { source, key });
            let sub_path = match &used.name {
                Name::File { mount, .. } if mount.unknown_sub_path => {
                    return vec![one(mount.path.clone(), None)];
                }
                Name::File { mount, .. } => mount.sub_path.as_ref().map(|path| (mount, path)),
                _ => None,
            };
            let each = keys
                .iter()
                .filter_map(|key| Some(one(shown(key)?, Some(key.clone()))));
            let each: Vec<_> = each.collect();
            if !each.is_empty() {
                return each;
            }
            match sub_path {
                Some((mount, _)) if mount.projected => {
                    let denied = sources[source].1.access == Access::Denied;
                    denied
                        .then(|| one(mount.path.clone(), None))
                        .into_iter()
                        .collect()
                }
                // The keys are the files at the top of the volume.
                Some((mount, key)) => vec![one(mount.path.clone(), Some(key.clone()))],
                None => shown("*").map(|name| one(name, None)).into_iter().collect(),
            }
        }
    }
}

/// When each running container of a pod started.
fn started(status: &Value) -> BTreeMap<String, Timestamp> {
    let statuses = [
        "initContainerStatuses",
        "containerStatuses",
        "ephemeralContainerStatuses",
    ];
    statuses
        .iter()
        .flat_map(|field| items(&status[field]))
        .filter_map(|status| {
            let at = time(&status["state"]["running"]["startedAt"])?;
            Some((text(&status["name"]), at))
        })
        .collect()
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::fake;
    use serde_json::json;

    fn pod(started: &str) -> Value {
        json!({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": { "name": "api-1", "namespace": "shop" },
            "spec": {
                "containers": [{
                    "name": "api",
                    "envFrom": [
                        { "configMapRef": { "name": "settings" } },
                        { "secretRef": { "name": "db" }, "prefix": "DB_" },
                        { "secretRef": { "name": "locked" }, "prefix": "L_" },
                    ],
                    "env": [
                        { "name": "PASSWORD", "valueFrom": { "secretKeyRef": { "name": "db", "key": "password" } } },
                        { "name": "GONE", "valueFrom": { "secretKeyRef": { "name": "db", "key": "gone", "optional": true } } },
                        { "name": "LOG_LEVEL", "value": "inline-value" },
                        { "name": "POD_IP", "valueFrom": { "fieldRef": { "fieldPath": "status.podIP" } } },
                    ],
                    "volumeMounts": [
                        { "name": "conf", "mountPath": "/etc/app/" },
                        { "name": "conf", "mountPath": "/app/level", "subPath": "LOG_LEVEL" },
                        { "name": "all", "mountPath": "/all" },
                        { "name": "all", "mountPath": "/one", "subPath": "certs" },
                        { "name": "data", "mountPath": "/data" },
                    ],
                }],
                "volumes": [
                    { "name": "conf", "configMap": { "name": "settings" } },
                    { "name": "all", "projected": { "sources": [
                        { "secret": { "name": "db", "items": [{ "key": "password", "path": "certs/pass" }] } },
                        { "configMap": { "name": "settings" } },
                        { "serviceAccountToken": { "path": "token" } },
                        { "downwardAPI": { "items": [{ "path": "ns", "fieldRef": { "fieldPath": "metadata.namespace" } }] } },
                    ] } },
                    { "name": "data", "emptyDir": {} },
                ],
            },
            "status": { "containerStatuses": [{ "name": "api", "state": { "running": { "startedAt": started } } }] },
        })
    }

    fn settings() -> Value {
        json!({
            "apiVersion": "v1", "kind": "ConfigMap",
            // Nothing says when it was last written.
            "metadata": { "name": "settings", "creationTimestamp": "2026-12-01T00:00:00Z" },
            "data": { "LOG_LEVEL": "config-value", "REGION": "config-value" },
        })
    }

    fn db() -> Value {
        json!({
            "metadata": {
                "name": "db", "creationTimestamp": "2026-12-01T00:00:00Z",
                "annotations": { "kubectl.kubernetes.io/last-applied-configuration": "secret-value" },
                "ownerReferences": [{ "apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret", "name": "vault-db", "uid": "1", "controller": true }],
                "managedFields": [
                    { "manager": "external-secrets", "operation": "Update", "time": "2026-12-10T10:00:00Z", "fieldsType": "FieldsV1", "fieldsV1": { "f:data": { "f:password": {} } } },
                    { "manager": "labeler", "operation": "Update", "time": "2026-12-20T10:00:00Z", "fieldsType": "FieldsV1", "fieldsV1": { "f:metadata": {} } },
                ],
            },
            "data": { "password": "secret-value", "user": "secret-value" },
        })
    }

    fn list(items: Vec<Value>) -> Value {
        json!({ "apiVersion": "v1", "kind": "List", "metadata": {}, "items": items })
    }

    async fn origins(started: &'static str) -> Origins {
        let (client, _) = fake::server(move |uri| {
            let (path, query) = uri.split_once('?').unwrap_or((uri, ""));
            match path.trim_start_matches("/api/v1/namespaces/shop/") {
                "pods/api-1" => Ok(pod(started)),
                "configmaps/settings" => Ok(settings()),
                "secrets" if query.contains("metadata.name%3Ddb") => Ok(list(vec![db()])),
                _ => Err(403),
            }
        });
        read(&client, "Pod", "shop", "api-1").await.unwrap()
    }

    /// `name: source/key` of each entry.
    fn shown(origins: &Origins, entries: &[Entry]) -> Vec<String> {
        entries
            .iter()
            .map(|entry| match &entry.origin {
                Origin::Source { source, key } => format!(
                    "{}: {}/{}",
                    entry.name,
                    origins.sources[*source].name,
                    key.as_deref().unwrap_or("*")
                ),
                Origin::Other { text } => format!("{}: {text}", entry.name),
            })
            .collect()
    }

    #[tokio::test]
    async fn names_the_source_of_each_variable_and_file_without_a_value() {
        let origins = origins("2026-12-15T10:00:00Z").await;
        assert_eq!(
            shown(&origins, &origins.variables),
            [
                "REGION: settings/REGION",
                "DB_password: db/password",
                "DB_user: db/user",
                "L_*: locked/*",
                "PASSWORD: db/password",
                "GONE: db/gone",
                // `env` wins over `envFrom`.
                "LOG_LEVEL: Set in the pod spec",
                "POD_IP: Field status.podIP of the pod",
            ]
        );
        assert_eq!(
            shown(&origins, &origins.files),
            [
                "/etc/app/LOG_LEVEL: settings/LOG_LEVEL",
                "/etc/app/REGION: settings/REGION",
                "/app/level: settings/LOG_LEVEL",
                "/all/certs/pass: db/password",
                "/all/LOG_LEVEL: settings/LOG_LEVEL",
                "/all/REGION: settings/REGION",
                "/all/token: Service account token",
                "/all/ns: Field metadata.namespace of the pod",
                "/one/pass: db/password",
            ]
        );
        let missing: Vec<_> = origins
            .variables
            .iter()
            .filter(|entry| entry.missing)
            .collect();
        assert_eq!((missing.len(), missing[0].name.as_str()), (1, "GONE"));
        let access: Vec<_> = origins.sources.iter().map(|source| source.access).collect();
        assert_eq!(access, [Access::Read, Access::Read, Access::Denied]);
        assert_eq!(
            origins.sources[1].external_secret.as_deref(),
            Some("vault-db")
        );

        let sent = serde_json::to_string(&origins).unwrap();
        for value in ["secret-value", "config-value", "inline-value"] {
            assert!(!sent.contains(value), "{sent}");
        }
    }

    #[tokio::test]
    async fn marks_a_container_that_started_before_the_last_write_only_when_it_is_recorded() {
        let older = |origins: &Origins, name: &str| {
            let mut entries = origins.variables.iter().chain(&origins.files);
            entries.find(|entry| entry.name == name).unwrap().older
        };
        let before = origins("2026-12-05T10:00:00Z").await;
        assert_eq!(older(&before, "PASSWORD"), Some(1));
        assert_eq!(older(&before, "/one/pass"), Some(1));
        // The kubelet refreshes it.
        assert_eq!(older(&before, "/all/certs/pass"), None);
        // The ConfigMap does not record its writes.
        assert_eq!(older(&before, "REGION"), None);
        assert_eq!(before.sources[1].older, 1);
        assert_eq!(
            before.sources[1].written.as_deref(),
            Some("2026-12-10T10:00:00Z")
        );

        // After the write to the data; the label written later changes nothing.
        let after = origins("2026-12-15T10:00:00Z").await;
        assert_eq!(older(&after, "PASSWORD"), Some(0));
        // Created again after the pod started.
        let recreated = origins("2026-11-30T10:00:00Z").await;
        assert_eq!(older(&recreated, "REGION"), Some(1));
    }

    #[tokio::test]
    async fn counts_the_older_pods_of_a_workload_by_their_own_spec() {
        let (client, _) = fake::server(|uri| {
            if uri.contains("/deployments/api") {
                return Ok(json!({
                    "apiVersion": "apps/v1", "kind": "Deployment", "metadata": { "name": "api" },
                    "spec": { "selector": { "matchLabels": { "app": "api" } }, "template": { "spec": pod("")["spec"] } },
                }));
            }
            if uri.contains("/pods?") {
                assert!(uri.contains("labelSelector=app%3Dapi"), "{uri}");
                // A pod of the version before, which did not use the Secret.
                let mut previous = pod("2026-12-05T10:00:00Z");
                previous["spec"]["containers"][0]["env"] = json!([]);
                previous["spec"]["containers"][0]["envFrom"] = json!([]);
                previous["spec"]["containers"][0]["volumeMounts"] = json!([]);
                let pods = ["2026-12-05T10:00:00Z", "2026-12-15T10:00:00Z"].map(pod);
                return Ok(list([pods.to_vec(), vec![previous]].concat()));
            }
            if uri.contains("/secrets?") {
                Ok(list(vec![db()]))
            } else {
                Err(404)
            }
        });
        let origins = read(&client, "Deployment", "shop", "api").await.unwrap();
        assert_eq!(origins.pods, Some(3));
        let password = origins
            .variables
            .iter()
            .find(|entry| entry.name == "PASSWORD");
        assert_eq!(password.unwrap().older, Some(1));
        // The ConfigMap is gone.
        assert_eq!(origins.sources[0].access, Access::Missing);
    }
}
