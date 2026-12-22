/**
 * A kind the cluster serves with list and watch, as the `sidebar_kinds` command returns it. `locked` applies to the
 * namespace a namespaced kind names.
 */
export type ServedKind = { group: string; kind: string; plural: string; namespace?: string | null; locked: boolean };

export type SidebarKind = ServedKind & { id: string; label: string };

export type KindGroup = { id: string; title: string; kinds: SidebarKind[] };

/** Not a kind: the cluster overview, listed first in the Cluster group so the sidebar and its kind finder reach it. */
export const OVERVIEW: ServedKind = { group: "", kind: "Overview", plural: "overview", locked: false };

/** Not a kind either: the Helm releases, which the helm binary lists. */
export const HELM_RELEASES: ServedKind = { group: "", kind: "HelmRelease", plural: "helmreleases", locked: false };
/** Nor the chart repositories, which the app reads from the objects that deploy charts and over HTTP. */
export const HELM_REPOSITORIES: ServedKind = { group: "", kind: "HelmRepository", plural: "helmrepositories", locked: false };

export const kindId = ({ group, kind }: { group: string; kind: string }) => `${group}/${kind}`;

// The built-in groups and their kinds in sidebar order, keyed "<API group>/<Kind>".
export const GROUPS: { id: string; title: string; kinds: string[] }[] = [
  { id: "cluster", title: "Cluster", kinds: ["/Overview", "/Node", "/Namespace", "/Event"] },
  {
    id: "workloads",
    title: "Workloads",
    kinds: ["/Pod", "apps/Deployment", "apps/StatefulSet", "apps/DaemonSet", "apps/ReplicaSet", "batch/Job", "batch/CronJob"],
  },
  {
    id: "config",
    title: "Config",
    kinds: [
      "/ConfigMap",
      "/Secret",
      "/ResourceQuota",
      "/LimitRange",
      "autoscaling/HorizontalPodAutoscaler",
      "policy/PodDisruptionBudget",
      "scheduling.k8s.io/PriorityClass",
      "node.k8s.io/RuntimeClass",
      "coordination.k8s.io/Lease",
      "admissionregistration.k8s.io/MutatingWebhookConfiguration",
      "admissionregistration.k8s.io/ValidatingWebhookConfiguration",
    ],
  },
  {
    id: "network",
    title: "Network",
    kinds: [
      "/Service",
      "/Endpoints",
      "discovery.k8s.io/EndpointSlice",
      "networking.k8s.io/Ingress",
      "networking.k8s.io/IngressClass",
      "networking.k8s.io/NetworkPolicy",
    ],
  },
  {
    id: "storage",
    title: "Storage",
    kinds: ["/PersistentVolumeClaim", "/PersistentVolume", "storage.k8s.io/StorageClass", "snapshot.storage.k8s.io/VolumeSnapshot"],
  },
  {
    id: "access",
    title: "Access control",
    kinds: [
      "/ServiceAccount",
      "rbac.authorization.k8s.io/Role",
      "rbac.authorization.k8s.io/RoleBinding",
      "rbac.authorization.k8s.io/ClusterRole",
      "rbac.authorization.k8s.io/ClusterRoleBinding",
    ],
  },
  { id: "helm", title: "Helm", kinds: ["/HelmRelease", "/HelmRepository"] },
  { id: "argo", title: "Argo CD", kinds: ["argoproj.io/Application", "argoproj.io/ApplicationSet", "argoproj.io/AppProject"] },
];

// Long names use their kubectl short form.
const SHORT: Record<string, string> = {
  "autoscaling/HorizontalPodAutoscaler": "HPAs",
  "policy/PodDisruptionBudget": "PDBs",
  "admissionregistration.k8s.io/MutatingWebhookConfiguration": "Mutating webhooks",
  "admissionregistration.k8s.io/ValidatingWebhookConfiguration": "Validating webhooks",
  "/PersistentVolumeClaim": "PVCs",
  "/PersistentVolume": "PVs",
  "/HelmRelease": "Releases",
  "/HelmRepository": "Repositories",
};

/** The plural in the case of the kind: NetworkPolicy and networkpolicies give NetworkPolicies. */
export function pluralLabel(kind: string, plural: string) {
  const lower = kind.toLowerCase();
  let common = 0;
  while (common < lower.length && lower[common] === plural[common]) common++;
  return kind.slice(0, common) + plural.slice(common);
}

/**
 * The built-in groups with the kinds the cluster serves, then the custom resources by API group. Groups with no
 * served kind are left out. Uncatalogued kinds of the Kubernetes API groups (*.k8s.io) stay out of the groups, as
 * Lens does; the kind finder still reaches them.
 */
export function groupKinds(served: ServedKind[]): { groups: KindGroup[]; custom: KindGroup[]; all: SidebarKind[] } {
  const all = served.map((kind) => {
    const id = kindId(kind);
    return { ...kind, id, label: SHORT[id] ?? pluralLabel(kind.kind, kind.plural) };
  });
  const byId = new Map(all.map((kind) => [kind.id, kind]));
  const catalogued = new Set(GROUPS.flatMap((group) => group.kinds));
  const groups = GROUPS.map(({ id, title, kinds }) => ({
    id,
    title,
    kinds: kinds.flatMap((kind) => byId.get(kind) ?? []),
  })).filter((group) => group.kinds.length > 0);
  const custom = new Map<string, SidebarKind[]>();
  for (const kind of all) {
    if (catalogued.has(kind.id) || !kind.group.includes(".") || kind.group.endsWith("k8s.io")) continue;
    custom.set(kind.group, [...(custom.get(kind.group) ?? []), kind]);
  }
  return {
    groups,
    custom: [...custom]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([group, kinds]) => ({
        id: `crd:${group}`,
        title: group,
        kinds: kinds.sort((a, b) => a.label.localeCompare(b.label)),
      })),
    all,
  };
}

// Discovery drops the short names in kube-rs, so the ones of kubectl for the built-in kinds, and of the common operators.
const SHORT_NAMES: Record<string, string> = {
  "/ConfigMap": "cm",
  "/Endpoints": "ep",
  "/Event": "ev",
  "/LimitRange": "limits",
  "/Namespace": "ns",
  "/Node": "no",
  "/PersistentVolume": "pv",
  "/PersistentVolumeClaim": "pvc",
  "/Pod": "po",
  "/ReplicationController": "rc",
  "/ResourceQuota": "quota",
  "/Service": "svc",
  "/ServiceAccount": "sa",
  "apiextensions.k8s.io/CustomResourceDefinition": "crd",
  "apps/DaemonSet": "ds",
  "apps/Deployment": "deploy",
  "apps/ReplicaSet": "rs",
  "apps/StatefulSet": "sts",
  "autoscaling/HorizontalPodAutoscaler": "hpa",
  "batch/CronJob": "cj",
  "certificates.k8s.io/CertificateSigningRequest": "csr",
  "networking.k8s.io/Ingress": "ing",
  "networking.k8s.io/NetworkPolicy": "netpol",
  "policy/PodDisruptionBudget": "pdb",
  "scheduling.k8s.io/PriorityClass": "pc",
  "storage.k8s.io/StorageClass": "sc",
  "argoproj.io/Application": "app",
  "argoproj.io/ApplicationSet": "appset",
  "argoproj.io/AppProject": "appproj",
  "cert-manager.io/Certificate": "cert",
};

/** The short name kubectl takes for a kind, if the app knows it. */
export const shortName = (id: string): string | undefined => SHORT_NAMES[id];

/**
 * The kinds whose label, kind, plural or short name contains `text`, ignoring case: the kind finder and the palette.
 * The kind of that exact name comes first, then those that start with it; a kind of the built-in groups before another of the same name.
 */
export function findKinds(kinds: SidebarKind[], text: string): SidebarKind[] {
  const wanted = text.trim().toLowerCase();
  const rank = (kind: SidebarKind) => {
    const names = [kind.label, kind.kind, kind.plural, shortName(kind.id) ?? kind.kind].map((name) => name.toLowerCase());
    if (names.includes(wanted)) return 0;
    if (names.some((name) => name.startsWith(wanted))) return 1;
    return names.some((name) => name.includes(wanted)) ? 2 : 3;
  };
  const other = ({ id }: SidebarKind) => Number(!GROUPS.some((group) => group.kinds.includes(id)));
  return kinds
    .map((kind) => ({ kind, rank: rank(kind) }))
    .filter(({ rank }) => rank < 3)
    .sort((a, b) => a.rank - b.rank || a.kind.label.localeCompare(b.kind.label) || other(a.kind) - other(b.kind))
    .map(({ kind }) => kind);
}
