//! What controls an object, in two layers: what manages it (its controller) and what deployed it (Argo CD, Helm,
//! Flux). One evaluation feeds the Managed by column of the lists, its filter and the detail header, so they agree.
//! Strongest first: the controller owner reference, then the first label or annotation rule that matches per layer,
//! then the field manager that wrote the object last, as a guess.
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::store::{nullable, pairs};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Confidence {
    #[serde(rename = "high")]
    High,
    #[default]
    #[serde(rename = "med")]
    Medium,
    #[serde(rename = "low")]
    Low,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layer {
    /// "Managed by": the controller, such as an ExternalSecret or a Certificate.
    Managed,
    /// "Deployed by": Argo CD, Helm or Flux.
    Deployed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    Label,
    Annotation,
}

/// A label or annotation that names what manages or deployed an object. Custom rules come from Settings > Clusters,
/// in the same shape.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub layer: Layer,
    pub field: Field,
    pub key: String,
    /// Matches only this value. Without it, any value matches and is the owner's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// The owner kind shown, such as Helm.
    pub shows: String,
    #[serde(default)]
    pub confidence: Confidence,
}

/// What an object is managed or deployed by.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Owner {
    pub kind: String,
    /// Empty when the rule names no object, such as the ExternalSecret label.
    pub name: String,
    pub confidence: Confidence,
    /// What it was read from, such as `ownerReference` or `label app.kubernetes.io/managed-by`.
    pub source: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provenance {
    pub managed_by: Option<Owner>,
    pub deployed_by: Option<Owner>,
    /// The field manager that wrote the object last, for operators no rule knows: kubectl, the cluster's own
    /// components and binnacle do not count. Lists leave it out.
    pub last_written_by: Option<Owner>,
}

impl Provenance {
    /// What the Managed by column shows and filters on: the kind of the nearest layer, or empty.
    pub fn kind(&self) -> &str {
        self.managed_by
            .as_ref()
            .or(self.deployed_by.as_ref())
            .map_or("", |owner| &owner.kind)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub(crate) struct OwnerRef {
    pub kind: String,
    pub name: String,
    pub controller: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct FieldManager {
    manager: String,
    time: String,
    /// Set for a write to a subresource, such as a controller updating `status`.
    subresource: String,
}

/// The parts of `metadata` provenance reads, for an object read whole.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Metadata {
    #[serde(deserialize_with = "pairs")]
    labels: Vec<(String, String)>,
    #[serde(deserialize_with = "pairs")]
    annotations: Vec<(String, String)>,
    #[serde(deserialize_with = "nullable")]
    owner_references: Vec<OwnerRef>,
    #[serde(deserialize_with = "nullable")]
    managed_fields: Vec<FieldManager>,
}

impl Metadata {
    pub fn facts(&self) -> Facts<'_> {
        Facts {
            labels: &self.labels,
            annotations: &self.annotations,
            controller: self.owner_references.iter().find(|owner| owner.controller),
            managers: &self.managed_fields,
        }
    }
}

/// What provenance is read from. The lists leave out `managers`, which they do not deserialize.
pub struct Facts<'a> {
    pub labels: &'a [(String, String)],
    pub annotations: &'a [(String, String)],
    pub(crate) controller: Option<&'a OwnerRef>,
    pub managers: &'a [FieldManager],
}

const ARGO_TRACKING_ID: &str = "argocd.argoproj.io/tracking-id";

/// The built-in rules, in the order they run, each from the source that sets it:
/// - argo-cd common/common.go `AnnotationKeyAppInstance`, value `<app>:<group>/<kind>:<namespace>/<name>`
///   (util/argo/resource_tracking.go `BuildAppInstanceValue`);
/// - fluxcd/pkg ssa/manager.go `SetOwnerLabels` (`<group>/name`), with group `kustomize.toolkit.fluxcd.io` in
///   kustomize-controller api/v1/groupversion_info.go;
/// - helm-controller internal/postrender/common_renderer.go `originLabels`, group `helm.toolkit.fluxcd.io`;
/// - helm pkg/action/validate.go `setMetadataVisitor`: `meta.helm.sh/release-name` and
///   `app.kubernetes.io/managed-by: Helm` on every object of a release;
/// - cert-manager pkg/apis/certmanager/v1/types.go `CertificateNameKey`, set on the Secret by
///   pkg/controller/certificates/issuing/internal/secret.go;
/// - external-secrets apis/externalsecrets/v1/externalsecret_types.go `LabelManaged`, always `true`;
/// - argo-cd `LabelKeyAppInstance`, the legacy label tracking, which charts also set: low.
///
/// Flux comes before Helm, as helm-controller installs with Helm and the objects carry both.
pub static BUILT_IN: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    use Field::*;
    use Layer::*;
    let rule = |layer, field, key: &str, value: Option<&str>, shows: &str, confidence| Rule {
        layer,
        field,
        key: key.into(),
        value: value.map(Into::into),
        shows: shows.into(),
        confidence,
    };
    vec![
        rule(
            Deployed,
            Annotation,
            ARGO_TRACKING_ID,
            None,
            "Argo CD",
            Confidence::Medium,
        ),
        rule(
            Deployed,
            Label,
            "kustomize.toolkit.fluxcd.io/name",
            None,
            "Flux Kustomization",
            Confidence::Medium,
        ),
        rule(
            Deployed,
            Label,
            "helm.toolkit.fluxcd.io/name",
            None,
            "Flux HelmRelease",
            Confidence::Medium,
        ),
        rule(
            Deployed,
            Annotation,
            "meta.helm.sh/release-name",
            None,
            "Helm",
            Confidence::Medium,
        ),
        rule(
            Deployed,
            Label,
            "app.kubernetes.io/managed-by",
            Some("Helm"),
            "Helm",
            Confidence::Medium,
        ),
        rule(
            Managed,
            Annotation,
            "cert-manager.io/certificate-name",
            None,
            "Certificate",
            Confidence::Medium,
        ),
        rule(
            Managed,
            Label,
            "reconcile.external-secrets.io/managed",
            Some("true"),
            "ExternalSecret",
            Confidence::Medium,
        ),
        rule(
            Deployed,
            Label,
            "app.kubernetes.io/instance",
            None,
            "Argo CD",
            Confidence::Low,
        ),
    ]
});

/// The provenance of an object. The custom rules run before the built-in ones; the controller owner reference wins
/// over any rule.
pub fn evaluate(facts: &Facts, custom: &[Rule]) -> Provenance {
    let mut provenance = Provenance {
        managed_by: facts.controller.map(|owner| Owner {
            kind: owner.kind.clone(),
            name: owner.name.clone(),
            confidence: Confidence::High,
            source: "ownerReference".into(),
        }),
        ..Provenance::default()
    };
    for rule in custom.iter().chain(BUILT_IN.iter()) {
        let layer = match rule.layer {
            Layer::Managed => &mut provenance.managed_by,
            Layer::Deployed => &mut provenance.deployed_by,
        };
        if layer.is_some() {
            continue;
        }
        let pairs = match rule.field {
            Field::Label => facts.labels,
            Field::Annotation => facts.annotations,
        };
        let Some((_, value)) = pairs.iter().find(|(key, _)| *key == rule.key) else {
            continue;
        };
        let name = match &rule.value {
            Some(wanted) if wanted != value => continue,
            Some(_) => "",
            // The tracking id starts with the application name.
            None if rule.key == ARGO_TRACKING_ID => value.split(':').next().unwrap_or_default(),
            None => value,
        };
        let field = match rule.field {
            Field::Label => "label",
            Field::Annotation => "annotation",
        };
        *layer = Some(Owner {
            kind: rule.shows.clone(),
            name: name.into(),
            confidence: rule.confidence,
            source: format!("{field} {}", rule.key),
        });
    }
    // RFC 3339 times in UTC sort as text; the later entry wins a tie.
    provenance.last_written_by = facts
        .managers
        .iter()
        .filter(|entry| {
            entry.subresource.is_empty()
                && !entry.manager.is_empty()
                && !is_built_in(&entry.manager)
        })
        .max_by(|a, b| a.time.cmp(&b.time))
        .map(|entry| Owner {
            kind: String::new(),
            name: entry.manager.clone(),
            confidence: Confidence::Low,
            source: "managedFields".into(),
        });
    provenance
}

/// A field manager that is no operator: kubectl (`kubectl-client-side-apply`, `kubectl-edit`, ...), the Kubernetes
/// components, k3s (`k3s`, `k3s-supervisor@<node>`) and binnacle itself.
fn is_built_in(manager: &str) -> bool {
    manager.starts_with("kubectl")
        || manager.starts_with("k3s")
        || [
            "kubelet",
            "kube-controller-manager",
            "kube-scheduler",
            "kube-apiserver",
            "binnacle",
        ]
        .contains(&manager)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn of(metadata: Value, custom: &[Rule]) -> Provenance {
        let metadata: Metadata = serde_json::from_value(metadata).unwrap();
        evaluate(&metadata.facts(), custom)
    }

    fn owner(kind: &str, name: &str, confidence: Confidence, source: &str) -> Option<Owner> {
        Some(Owner {
            kind: kind.into(),
            name: name.into(),
            confidence,
            source: source.into(),
        })
    }

    #[test]
    fn evaluates_each_rule_and_confidence() {
        use Confidence::*;
        let cases = [
            (
                json!({ "ownerReferences": [
                    { "kind": "ReplicaSet", "name": "web-6c8d", "controller": false },
                    { "kind": "ExternalSecret", "name": "db", "controller": true },
                ]}),
                owner("ExternalSecret", "db", High, "ownerReference"),
                None,
            ),
            (
                json!({ "annotations": { ARGO_TRACKING_ID: "authentik:apps/Deployment:apps/server" } }),
                None,
                owner(
                    "Argo CD",
                    "authentik",
                    Medium,
                    "annotation argocd.argoproj.io/tracking-id",
                ),
            ),
            (
                json!({ "labels": {
                    "kustomize.toolkit.fluxcd.io/name": "apps",
                    "kustomize.toolkit.fluxcd.io/namespace": "flux-system",
                }}),
                None,
                owner(
                    "Flux Kustomization",
                    "apps",
                    Medium,
                    "label kustomize.toolkit.fluxcd.io/name",
                ),
            ),
            (
                json!({
                    "labels": { "helm.toolkit.fluxcd.io/name": "grafana", "app.kubernetes.io/managed-by": "Helm" },
                    "annotations": { "meta.helm.sh/release-name": "grafana" },
                }),
                None,
                owner(
                    "Flux HelmRelease",
                    "grafana",
                    Medium,
                    "label helm.toolkit.fluxcd.io/name",
                ),
            ),
            (
                json!({
                    "labels": { "app.kubernetes.io/managed-by": "Helm", "app.kubernetes.io/instance": "grafana" },
                    "annotations": { "meta.helm.sh/release-name": "grafana", "meta.helm.sh/release-namespace": "obs" },
                }),
                None,
                owner(
                    "Helm",
                    "grafana",
                    Medium,
                    "annotation meta.helm.sh/release-name",
                ),
            ),
            (
                json!({ "labels": { "app.kubernetes.io/managed-by": "Helm" } }),
                None,
                owner("Helm", "", Medium, "label app.kubernetes.io/managed-by"),
            ),
            (
                json!({ "annotations": {
                    "cert-manager.io/certificate-name": "web-tls",
                    "cert-manager.io/issuer-name": "letsencrypt",
                }}),
                owner(
                    "Certificate",
                    "web-tls",
                    Medium,
                    "annotation cert-manager.io/certificate-name",
                ),
                None,
            ),
            (
                json!({ "labels": { "reconcile.external-secrets.io/managed": "true" } }),
                owner(
                    "ExternalSecret",
                    "",
                    Medium,
                    "label reconcile.external-secrets.io/managed",
                ),
                None,
            ),
            (
                json!({ "labels": { "reconcile.external-secrets.io/managed": "false" } }),
                None,
                None,
            ),
            (
                json!({ "labels": { "app.kubernetes.io/instance": "open-webui" } }),
                None,
                owner(
                    "Argo CD",
                    "open-webui",
                    Low,
                    "label app.kubernetes.io/instance",
                ),
            ),
            // Two layers at once: the Secret of an ExternalSecret that Argo CD deployed.
            (
                json!({
                    "ownerReferences": [{ "kind": "ExternalSecret", "name": "authentik-db", "controller": true }],
                    "labels": { "reconcile.external-secrets.io/managed": "true" },
                    "annotations": { ARGO_TRACKING_ID: "authentik:/Secret:apps/authentik-db" },
                }),
                owner("ExternalSecret", "authentik-db", High, "ownerReference"),
                owner(
                    "Argo CD",
                    "authentik",
                    Medium,
                    "annotation argocd.argoproj.io/tracking-id",
                ),
            ),
            (
                json!({ "labels": null, "ownerReferences": null }),
                None,
                None,
            ),
        ];
        for (metadata, managed, deployed) in cases {
            let provenance = of(metadata.clone(), &[]);
            assert_eq!(
                (provenance.managed_by, provenance.deployed_by),
                (managed, deployed),
                "{metadata}"
            );
        }
    }

    #[test]
    fn runs_custom_rules_before_the_built_in_ones() {
        let custom: Vec<Rule> = serde_json::from_value(json!([
            { "layer": "deployed", "field": "label", "key": "app.kubernetes.io/managed-by", "value": "ansible", "shows": "Ansible" },
            { "layer": "deployed", "field": "label", "key": "app.kubernetes.io/instance", "shows": "Kapp app" },
        ]))
        .unwrap();
        let deployed = |labels: Value| of(json!({ "labels": labels }), &custom).deployed_by;
        assert_eq!(
            deployed(json!({ "app.kubernetes.io/managed-by": "ansible" })),
            owner(
                "Ansible",
                "",
                Confidence::Medium,
                "label app.kubernetes.io/managed-by"
            )
        );
        assert_eq!(
            deployed(
                json!({ "app.kubernetes.io/instance": "x", "app.kubernetes.io/managed-by": "Helm" })
            ),
            owner(
                "Kapp app",
                "x",
                Confidence::Medium,
                "label app.kubernetes.io/instance"
            )
        );
    }

    #[test]
    fn guesses_the_last_writer_from_the_field_managers() {
        let provenance = of(
            json!({ "managedFields": [
                { "manager": "kubectl", "operation": "Update", "time": "2026-01-01T00:00:00Z" },
                { "manager": "kustomize-controller", "operation": "Apply", "time": "2026-02-01T00:00:00Z" },
                { "manager": "k3s", "operation": "Update", "time": "2026-03-01T00:00:00Z", "subresource": "status" },
            ]}),
            &[],
        );
        assert_eq!(
            provenance.last_written_by,
            owner("", "kustomize-controller", Confidence::Low, "managedFields")
        );
        assert_eq!(provenance.kind(), "");
    }

    #[test]
    fn leaves_out_kubectl_the_cluster_and_binnacle_as_last_writers() {
        let written = |manager: &str| {
            of(json!({ "managedFields": [{ "manager": manager, "operation": "Update", "time": "2026-01-01T00:00:00Z" }] }), &[])
                .last_written_by
        };
        for manager in [
            "kubectl-client-side-apply",
            "kubectl-edit",
            "kubelet",
            "kube-controller-manager",
            "k3s",
            "k3s-supervisor@node-0",
            "binnacle",
        ] {
            assert_eq!(written(manager), None, "{manager}");
        }
        assert_eq!(
            written("e2e-operator"),
            owner("", "e2e-operator", Confidence::Low, "managedFields")
        );
    }

    #[test]
    fn names_the_nearest_layer_for_the_list() {
        let provenance = of(
            json!({
                "ownerReferences": [{ "kind": "ReplicaSet", "name": "web-6c8d", "controller": true }],
                "labels": { "app.kubernetes.io/managed-by": "Helm" },
            }),
            &[],
        );
        assert_eq!(provenance.kind(), "ReplicaSet");
        let deployed = of(
            json!({ "labels": { "app.kubernetes.io/managed-by": "Helm" } }),
            &[],
        );
        assert_eq!(deployed.kind(), "Helm");
    }

    #[test]
    fn serializes_as_the_frontend_reads_it() {
        let provenance = of(
            json!({ "labels": { "app.kubernetes.io/managed-by": "Helm" } }),
            &[],
        );
        assert_eq!(
            serde_json::to_value(provenance).unwrap(),
            json!({
                "managedBy": null,
                "deployedBy": { "kind": "Helm", "name": "", "confidence": "med", "source": "label app.kubernetes.io/managed-by" },
                "lastWrittenBy": null,
            })
        );
        let rule = &BUILT_IN[4];
        assert_eq!(
            serde_json::to_value(rule).unwrap(),
            json!({ "layer": "deployed", "field": "label", "key": "app.kubernetes.io/managed-by", "value": "Helm", "shows": "Helm", "confidence": "med" })
        );
    }
}
