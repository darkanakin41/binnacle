// The contract of the cluster overview, see crates/binnacle-kube/src/overview.rs.
import type { Status } from "./theme/status";
import type { Answer } from "./metrics";

/** Why the pods of a workload are not healthy, see crates/binnacle-kube/src/cause.rs. */
export type Reason = "memory" | "image" | "config" | "crash" | "evicted" | "unscheduled" | "lost" | "notReady" | "starting" | "other";
/** Something that needs attention: a workload with its pods as one, or another object. */
export type Concern = {
  status: Status;
  title: string;
  group: string;
  kind: string;
  /** Empty for a cluster-scoped object. */
  namespace: string;
  name: string;
  cause: string;
  /** How much of the workload it affects, such as `2 of 3 pods, 7 restarts`. */
  scope: string;
  next: string;
  reason: Reason | null;
  /** The pod whose logs, events and use tell more. */
  pod: string | null;
  fromMetrics: boolean;
};
/** CPU in cores, memory in bytes; `used` is null without the metrics API. */
export type Capacity = { used: number | null; requested: number; allocatable: number };
/** One node's capacity, from `resource_detail`; its running pods count as both used and requested. */
export type NodeCapacity = { cpu: Capacity; memory: Capacity; pods: Capacity };
export type NodeUse = { name: string; controlPlane: boolean; ready: boolean; cpu: Capacity; memory: Capacity };
export type Heavy = { name: string; cpu: number; memory: number };
export type Overview = {
  concerns: Concern[];
  healthy: number;
  metrics: boolean;
  cpu: Capacity;
  memory: Capacity;
  nodes: NodeUse[];
  namespaces: Heavy[];
  workloads: Heavy[];
  /** Why some lists failed, each a sentence; what they hold is missing from the rest. */
  failures: string[];
};

/** A tab of the object's detail that a concern opens at. */
export type ConcernView = "overview" | "metrics" | "logs" | "events" | "yaml" | "pods";
/** `resource` is the object of the concern, or the pod that tells more about it. */
export type ConcernAction = { label: string; view: ConcernView; resource: Pick<Concern, "group" | "kind" | "namespace" | "name"> };

/** The one or two next actions of a concern, each a tab of the detail of the object or of its pod, from what is wrong. */
export function concernActions({ group, kind, namespace, name, reason, pod, fromMetrics }: Concern): ConcernAction[] {
  const object = { group, kind, namespace, name };
  const own = pod === null ? object : { group: "", kind: "Pod", namespace, name: pod };
  const open: ConcernAction = { label: "Open", view: "overview", resource: object };
  if (group === "" && kind === "Node") return [open, { label: "Pods", view: "pods", resource: object }];
  if (fromMetrics) return [{ label: "Metrics", view: "metrics", resource: own }, { label: "Edit limits", view: "yaml", resource: object }];
  if (reason === "crash" || reason === "memory" || reason === "notReady") return [{ label: "Logs", view: "logs", resource: own }, open];
  return [{ label: "Events", view: "events", resource: own }, open];
}

/** The pack panel whose query gives the share of throttled CPU periods of every pod. */
export const THROTTLING_PANEL = "cluster-cpu-throttling";
/** The range the throttling is measured over. */
export const THROTTLING_WINDOW = "5m";
/** A pod throttled in this share of its CPU periods or more needs attention. */
const THROTTLED = 0.25;

// The suffixes Kubernetes gives the pods of a Deployment or a DaemonSet, whose random parts have no vowel, and of a
// StatefulSet. The metric names no owner, so this only names the entry; its actions open the pod itself.
const POD_SUFFIX = /(-[bcdfghjklmnpqrstvwxz2456789]{6,10})?-[bcdfghjklmnpqrstvwxz2456789]{5}$|-\d+$/;

/** A warning for each workload with pods throttled in THROTTLED of their CPU periods or more, from the answer of the throttling query. */
export function throttled(answer: Answer): Concern[] {
  const workloads = new Map<string, { workload: string; namespace: string; pods: { name: string; share: number }[] }>();
  for (const { labels, value } of answer.rows) {
    const share = Number(value);
    if (!(share >= THROTTLED) || !labels.pod) continue;
    const [namespace, workload] = [labels.namespace ?? "", labels.pod.replace(POD_SUFFIX, "")];
    const key = `${namespace}/${workload}`;
    const found = workloads.get(key) ?? { workload, namespace, pods: [] };
    workloads.set(key, found);
    found.pods.push({ name: labels.pod, share });
  }
  return [...workloads.values()].map(({ workload, namespace, pods }) => {
    const worst = pods.reduce((most, pod) => (pod.share > most.share ? pod : most));
    return {
      status: "pend",
      title: `${workload} is CPU-throttled`,
      group: "",
      kind: "Pod",
      namespace,
      name: worst.name,
      cause: `Throttled in ${Math.round(worst.share * 100)}% of its CPU periods over the last ${THROTTLING_WINDOW}.`,
      scope: pods.length > 1 ? `${pods.length} pods` : "",
      next: "Raise or remove its CPU limit: throttling slows it down without any restart to show it.",
      reason: null,
      pod: worst.name,
      fromMetrics: true,
    };
  });
}
