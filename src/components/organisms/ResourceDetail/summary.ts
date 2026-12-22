import type { Status } from "../../../theme/status";
import type { ContainerStatus } from "./Containers";

export type OwnerReference = { apiVersion: string; kind: string; name: string; controller?: boolean };
export type Condition = { type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string };

/** An object as the API server returns it; only the fields the detail reads are typed. */
export type KubeObject = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    uid?: string;
    resourceVersion?: string;
    creationTimestamp?: string;
    deletionTimestamp?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    ownerReferences?: OwnerReference[];
    finalizers?: string[];
  };
  spec?: { nodeName?: string; replicas?: number; unschedulable?: boolean; suspend?: boolean; scaleTargetRef?: { kind: string; name: string } };
  status?: { phase?: string; podIP?: string; conditions?: Condition[]; containerStatuses?: ContainerStatus[] };
  /** The operation an Argo CD Application asks its controller to run, such as a sync. */
  operation?: object;
};

// A pod's phase or a container's reason, read from the full object; any other reason is why a container waits or
// stopped. The lists, badges and Home use crates/binnacle-kube/src/health.rs, which reads the list row instead.
export const POD: Record<string, Status> = { Running: "ok", Succeeded: "ok", Pending: "pend", ContainerCreating: "pend", PodInitializing: "pend", Unknown: "unk" };

/** An object the detail links to. `namespace` is ignored for a cluster-scoped kind. */
export type Ref = { group: string; kind: string; namespace: string; name: string };

/**
 * The status of any kind, as the list would show it: a container's waiting or failed reason for a pod, else its phase,
 * else its Ready or Available condition. Undefined for a kind that reports none.
 */
export function summaryStatus({ metadata, status }: KubeObject): { status: Status; reason: string } | undefined {
  if (metadata.deletionTimestamp) return { status: "term", reason: "Terminating" };
  const stuck = status?.containerStatuses
    ?.map(({ state }) => state?.waiting?.reason ?? state?.terminated?.reason)
    .find((reason) => reason && reason !== "Completed");
  const phase = stuck ?? status?.phase;
  if (phase) return { status: POD[phase] ?? "fail", reason: phase };
  const condition = status?.conditions?.find(({ type }) => type === "Ready") ?? status?.conditions?.find(({ type }) => type === "Available");
  if (!condition) return undefined;
  if (condition.status === "True") return { status: "ok", reason: condition.type };
  if (condition.status === "False") return { status: "fail", reason: condition.reason ?? `Not ${condition.type}` };
  return { status: "unk", reason: "Unknown" };
}

/** The API group of an `apiVersion`, empty for the core group. */
export const apiGroup = (apiVersion: string) => (apiVersion.includes("/") ? apiVersion.split("/")[0] : "");

/** The owners of the object, then the node of a pod. */
export function related({ metadata, spec }: KubeObject): Ref[] {
  const owners = (metadata.ownerReferences ?? []).map(({ apiVersion, kind, name }) => ({
    group: apiGroup(apiVersion),
    kind,
    namespace: metadata.namespace ?? "",
    name,
  }));
  return spec?.nodeName ? [...owners, { group: "", kind: "Node", namespace: "", name: spec.nodeName }] : owners;
}
