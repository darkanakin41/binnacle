// The contract of the cluster overview, see crates/binnacle-kube/src/overview.rs.
import type { Status } from "./theme/status";
import type { Answer } from "./metrics";

export type Concern = {
  status: Status;
  title: string;
  group: string;
  kind: string;
  /** Empty for a cluster-scoped object. */
  namespace: string;
  name: string;
  cause: string;
  next: string;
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
export type ConcernAction = { label: string; view: ConcernView };

/** The one or two next actions of a concern, each a tab of the object's detail, from what is wrong with it. */
export function concernActions({ kind, group, title, fromMetrics }: Concern): ConcernAction[] {
  if (group === "" && kind === "Node") return [{ label: "Open", view: "overview" }, { label: "Pods", view: "pods" }];
  if (group === "" && kind === "Pod") {
    if (fromMetrics) return [{ label: "Metrics", view: "metrics" }, { label: "Edit limits", view: "yaml" }];
    // The title of an unhealthy object is its kind, then the reason its Status cell gives.
    if (/ (CrashLoopBackOff|Error|OOMKilled)$/.test(title)) return [{ label: "Logs", view: "logs" }, { label: "Events", view: "events" }];
  }
  return [{ label: "Events", view: "events" }, { label: "Open", view: "overview" }];
}

/** The pack panel whose query gives the share of throttled CPU periods of every pod. */
export const THROTTLING_PANEL = "cluster-cpu-throttling";
/** The range the throttling is measured over. */
export const THROTTLING_WINDOW = "5m";
/** A pod throttled in this share of its CPU periods or more needs attention. */
const THROTTLED = 0.25;

/** A warning for each pod throttled in THROTTLED of its CPU periods or more, from the answer of the throttling query. */
export function throttled(answer: Answer): Concern[] {
  return answer.rows.flatMap(({ labels, value }) => {
    const share = Number(value);
    if (!(share >= THROTTLED) || !labels.pod) return [];
    return [
      {
        status: "pend",
        title: "CPU-throttled",
        group: "",
        kind: "Pod",
        namespace: labels.namespace ?? "",
        name: labels.pod,
        cause: `Throttled in ${Math.round(share * 100)}% of its CPU periods over the last ${THROTTLING_WINDOW}.`,
        next: "Raise or remove its CPU limit: throttling slows it down without any restart to show it.",
        fromMetrics: true,
      },
    ];
  });
}
