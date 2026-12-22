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

/**
 * What a delete of an object of `group`/`kind` takes with it. `children` are the ones of its detail, null when the user
 * may not list them, and `replicaSets` the count of a Deployment, undefined until known. A kind whose owned objects the
 * detail does not count says so.
 */
export function deletedWith(group: string, kind: string, children: unknown[] | null, replicaSets?: number): string {
  const id = `${group}/${kind}`;
  if (id === "/Pod") return "Its logs are lost.";
  if (id === "/Namespace") return "Every object in the namespace goes with it.";
  const one = OWNS[id];
  if (!one) return `Any object it owns goes with it. Binnacle does not count what a ${kind} owns.`;
  const owned = children ? counted(children.length, one) : `its ${one}s (you may not list them)`;
  if (id !== "apps/Deployment") return `This also deletes ${owned}${one === "Job" ? " and their pods" : ""}.`;
  return `This also deletes ${owned} and ${replicaSets === undefined ? "its ReplicaSets" : counted(replicaSets, "ReplicaSet")}, with the rollback history.`;
}
