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

/** The kinds whose label, kind or plural contains `text`, ignoring case, by label: the kind finder and the palette. */
export const findKinds = (kinds: SidebarKind[], text: string) =>
  kinds
    .filter((kind) => [kind.label, kind.kind, kind.plural].some((name) => name.toLowerCase().includes(text.toLowerCase())))
    .sort((a, b) => a.label.localeCompare(b.label));
