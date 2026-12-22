import type { Environment } from "./clusters";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { confirmation, type Confirmation, type Safety } from "./safety";

/** What the detail header offers on one object. */
export type ObjectAction = "scale" | "restart" | "run" | "suspend" | "resume" | "renew" | "refresh" | "sync" | "cordon" | "uncordon" | "drain" | "force-sync" | "delete";

const SCALES = ["apps/Deployment", "apps/StatefulSet", "apps/ReplicaSet"];
const RESTARTS = ["apps/Deployment", "apps/StatefulSet", "apps/DaemonSet"];

const LOGS = ["/Pod", ...SCALES, "apps/DaemonSet", "batch/Job"];
/** Whether the detail of a `kind` has logs: its own, or those of the pods it selects. */
export const hasLogs = (group: string, kind: string) => LOGS.includes(`${group}/${kind}`);

/** Whether the pods of `kind` change over in a rollout, which its status reports. */
export const rollsOut = (group: string, kind: string) => RESTARTS.includes(`${group}/${kind}`);

/** The ExternalSecret that Force sync refreshes: the object itself, or the one that controls a Secret. */
export function externalSecretOf(group: string, kind: string, object: KubeObject): string | undefined {
  if (`${group}/${kind}` === "external-secrets.io/ExternalSecret") return object.metadata.name;
  if (`${group}/${kind}` !== "/Secret") return undefined;
  return object.metadata.ownerReferences?.find((owner) => owner.controller && owner.kind === "ExternalSecret" && owner.apiVersion.startsWith("external-secrets.io/"))?.name;
}

/** The actions of an object of `group`/`kind`, in the order the header shows them. Every kind can be deleted. */
export function objectActions(group: string, kind: string, object: KubeObject): ObjectAction[] {
  const id = `${group}/${kind}`;
  const actions: ObjectAction[] = [];
  if (SCALES.includes(id)) actions.push("scale");
  if (RESTARTS.includes(id)) actions.push("restart");
  if (id === "batch/CronJob") actions.push("run", object.spec?.suspend ? "resume" : "suspend");
  if (id === "cert-manager.io/Certificate") actions.push("renew");
  if (id === "argoproj.io/Application") actions.push("sync", "refresh");
  if (id === "/Node") actions.push(object.spec?.unschedulable ? "uncordon" : "cordon", "drain");
  if (externalSecretOf(group, kind, object)) actions.push("force-sync");
  actions.push("delete");
  return actions;
}

/** How the app confirms `action`; `replicas` is the count a scale asks for, `managed` whether a controller resets it. */
export function actionCheck(action: ObjectAction, kind: string, replicas: number, environment: Environment, safety?: Safety, managed = false): Confirmation {
  switch (action) {
    case "restart":
    case "run":
      return confirmation("restart", "object", environment, safety);
    case "force-sync":
    case "renew":
    case "sync":
      return confirmation("force-sync", "object", environment, safety);
    case "cordon":
    case "drain":
      return confirmation("drain", "cluster", environment, safety);
    case "delete":
      return kind === "Namespace" ? confirmation("delete-namespace", "cluster", environment, safety) : confirmation("delete", "object", environment, safety);
    case "scale":
      if (replicas === 0) return confirmation("scale-to-zero", "object", environment, safety);
      if (managed) return confirmation("apply-managed", "object", environment, safety);
      break;
    case "suspend":
      return confirmation(managed ? "apply-managed" : "restart", "object", environment, safety);
    case "resume":
      if (managed) return confirmation("apply-managed", "object", environment, safety);
  }
  // Scaling up, resuming, uncordoning or a refresh destroys nothing: a plain confirm, in production too, and still none in read-only mode.
  const plain = confirmation("restart", "object", environment, safety);
  return plain.allowed ? { allowed: true } : plain;
}

/** The kinds whose detail counts the objects they own, and that kind; the pods of a workload are the ones its selector matches. */
const OWNS: Record<string, string> = {
  "apps/Deployment": "pod",
  "apps/StatefulSet": "pod",
  "apps/DaemonSet": "pod",
  "apps/ReplicaSet": "pod",
  "batch/CronJob": "Job",
  "cert-manager.io/Certificate": "CertificateRequest",
};

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

// Argo CD deletes what an Application deployed before it lets go of one with this finalizer; `/background` and
// `/foreground` after it say how.
const DELETES_RESOURCES = "resources-finalizer.argocd.argoproj.io";
/** The names Argo CD gives the cluster it runs on. */
const IN_CLUSTER = ["in-cluster", "https://kubernetes.default.svc"];

type Application = {
  spec?: { destination?: { name?: string; server?: string } };
  status?: { resources?: { kind: string; health?: { status?: string } }[] };
};

/** What Argo CD does with the objects an Application deployed once it is deleted. */
function deployedBy(object: KubeObject): string {
  const { spec, status } = object as unknown as Application;
  if (!object.metadata.finalizers?.some((finalizer) => finalizer.split("/")[0] === DELETES_RESOURCES))
    return "What it deployed stays on the cluster: it does not carry the resources finalizer of Argo CD.";
  const kinds = new Map<string, number>();
  for (const { kind, health } of status?.resources ?? []) if (health?.status !== "Missing") kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  const objects = [...kinds.values()].reduce((sum, count) => sum + count, 0);
  const which = objects > 0 ? `: ${counted(objects, "object")} (${[...kinds].map(([kind, count]) => `${count} ${kind}`).join(", ")})` : "";
  const cluster = spec?.destination?.name || spec?.destination?.server;
  const where = cluster && !IN_CLUSTER.includes(cluster) ? `, on the cluster ${cluster}` : "";
  return `Argo CD also deletes what this Application deployed${where}${which}. Its resources finalizer asks for that.`;
}

/** An ExternalSecret owns the Secret it writes unless its creation policy says otherwise. */
function secretOf(object: KubeObject): string {
  const { target } = (object.spec ?? {}) as { target?: { name?: string; creationPolicy?: string } };
  const secret = `the Secret ${target?.name || object.metadata.name}`;
  const policy = target?.creationPolicy || "Owner";
  return policy === "Owner" ? `This also deletes ${secret}, which it owns.` : `It does not own ${secret}, which stays (creation policy ${policy}).`;
}

/**
 * What a delete of `object`, of `group`/`kind`, takes with it. `children` are the ones of its detail, null when the user
 * may not list them. `asked` is the count the detail does not hold, undefined until known: the ReplicaSets of a
 * Deployment, or the pods of a Job. A kind whose owned objects nothing counts says so.
 */
export function deletedWith(group: string, kind: string, children: unknown[] | null, asked?: number, object?: KubeObject): string {
  const id = `${group}/${kind}`;
  if (id === "/Pod") return "Its logs are lost.";
  if (id === "/Namespace") return "Every object in the namespace goes with it.";
  if (id === "batch/Job") return `This also deletes ${asked === undefined ? "its pods" : counted(asked, "pod")}, logs included.`;
  if (id === "argoproj.io/Application" && object) return deployedBy(object);
  if (id === "external-secrets.io/ExternalSecret" && object) return secretOf(object);
  const one = OWNS[id];
  if (!one) return `Any object it owns goes with it. Binnacle does not count what a ${kind} owns.`;
  const owned = children ? counted(children.length, one) : `its ${one}s (you may not list them)`;
  if (id !== "apps/Deployment") return `This also deletes ${owned}${one === "Job" ? " and their pods" : ""}.`;
  return `This also deletes ${owned} and ${asked === undefined ? "its ReplicaSets" : counted(asked, "ReplicaSet")}, with the rollback history.`;
}
