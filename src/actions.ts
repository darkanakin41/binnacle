import type { Environment } from "./clusters";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { confirmation, type Confirmation, type Safety } from "./safety";

/** What the detail header offers on one object. */
export type ObjectAction = "scale" | "restart" | "cordon" | "uncordon" | "drain" | "delete";

const SCALES = ["apps/Deployment", "apps/StatefulSet", "apps/ReplicaSet"];
const RESTARTS = ["apps/Deployment", "apps/StatefulSet", "apps/DaemonSet"];

/** The actions of an object of `group`/`kind`, in the order the header shows them. Every kind can be deleted. */
export function objectActions(group: string, kind: string, object: KubeObject): ObjectAction[] {
  const id = `${group}/${kind}`;
  const actions: ObjectAction[] = [];
  if (SCALES.includes(id)) actions.push("scale");
  if (RESTARTS.includes(id)) actions.push("restart");
  if (id === "/Node") actions.push(object.spec?.unschedulable ? "uncordon" : "cordon", "drain");
  actions.push("delete");
  return actions;
}

/** How the app confirms `action`; `replicas` is the count a scale asks for, `managed` whether a controller resets it. */
export function actionCheck(action: ObjectAction, kind: string, replicas: number, environment: Environment, safety?: Safety, managed = false): Confirmation {
  switch (action) {
    case "restart":
      return confirmation("restart", "object", environment, safety);
    case "cordon":
    case "drain":
      return confirmation("drain", "cluster", environment, safety);
    case "delete":
      return kind === "Namespace" ? confirmation("delete-namespace", "cluster", environment, safety) : confirmation("delete", "object", environment, safety);
    case "scale":
      if (replicas === 0) return confirmation("scale-to-zero", "object", environment, safety);
      if (managed) return confirmation("apply-managed", "object", environment, safety);
  }
  // Scaling up or uncordoning destroys nothing: a plain confirm, in production too, and still none in read-only mode.
  const plain = confirmation("restart", "object", environment, safety);
  return plain.allowed ? { allowed: true } : plain;
}
