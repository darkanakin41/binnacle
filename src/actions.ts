import type { Environment } from "./clusters";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { confirmation, type Confirmation, type Safety } from "./safety";

/** What the detail header offers on one object. */
export type ObjectAction = "scale" | "restart" | "renew" | "refresh" | "sync" | "cordon" | "uncordon" | "drain" | "force-sync" | "delete";

const SCALES = ["apps/Deployment", "apps/StatefulSet", "apps/ReplicaSet"];
const RESTARTS = ["apps/Deployment", "apps/StatefulSet", "apps/DaemonSet"];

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
  }
  // Scaling up, uncordoning or a refresh destroys nothing: a plain confirm, in production too, and still none in read-only mode.
  const plain = confirmation("restart", "object", environment, safety);
  return plain.allowed ? { allowed: true } : plain;
}
