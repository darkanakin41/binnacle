import type { Environment } from "./clusters";

/** The destructive actions. Apply without a diff is no settings choice: production refuses it. */
export type Action = "delete" | "scale-to-zero" | "restart" | "force-sync" | "helm" | "apply-managed" | "apply-without-diff" | "drain" | "delete-namespace";
/** What an action lands on: one object, or the whole cluster. */
export type Scope = "object" | "cluster";
/** Outside production: a plain confirm, or typing the name. */
export type Check = "confirm" | "type";

/** Settings > Clusters > Safety of one context. */
export type Safety = {
  /** The app refuses every write action on the context, in Rust too. */
  readOnly?: boolean;
  /** Outside production; absent means the default of the action. */
  checks?: Partial<Record<Action, Check>>;
  /** The namespaces the namespace picker offers: names or `*` patterns. An allow list also hides All namespaces. */
  namespaces?: { allow?: string[]; deny?: string[] };
};

/** The actions Settings > Clusters > Safety lists, with what each lands on. */
export const ACTIONS: { action: Action; label: string; scope: Scope }[] = [
  { action: "delete", label: "Delete a resource", scope: "object" },
  { action: "scale-to-zero", label: "Scale to 0", scope: "object" },
  { action: "restart", label: "Restart a workload, run or suspend a CronJob", scope: "object" },
  { action: "force-sync", label: "Force sync, renew, Argo CD sync or rollback", scope: "object" },
  { action: "helm", label: "Upgrade or roll back a Helm release", scope: "object" },
  { action: "apply-managed", label: "Apply over a managed resource", scope: "object" },
  { action: "drain", label: "Cordon or drain a node", scope: "cluster" },
  { action: "delete-namespace", label: "Delete a namespace", scope: "cluster" },
];

const TYPED_BY_DEFAULT: Action[] = ["drain", "delete-namespace"];

export const defaultCheck = (action: Action): Check => (TYPED_BY_DEFAULT.includes(action) ? "type" : "confirm");

/** Refused with a reason, or allowed after a dialog; `type` names what the user types: the object or the cluster name. */
export type Confirmation = { allowed: false; reason: string } | { allowed: true; type?: Scope };

/** How the app confirms `action` on a context. Every action asks; only the form of the dialog changes. */
export function confirmation(action: Action, scope: Scope, environment: Environment, safety: Safety = {}): Confirmation {
  if (safety.readOnly) return { allowed: false, reason: "Read-only mode is on for this cluster." };
  if (environment === "production") {
    if (action === "apply-without-diff") return { allowed: false, reason: "Production applies a change only after its diff." };
    return { allowed: true, type: scope };
  }
  return (safety.checks?.[action] ?? defaultCheck(action)) === "type" ? { allowed: true, type: scope } : { allowed: true };
}
