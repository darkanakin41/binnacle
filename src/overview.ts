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
};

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
