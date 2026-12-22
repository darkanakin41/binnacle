import { invoke } from "@tauri-apps/api/core";
import type { Answer, HistorySource } from "./metrics";

export type Alert = {
  name: string;
  /** As its rule sets it, such as `critical`; empty without one. */
  severity: string;
  /** What it is about, such as `shop/web-0` or a node; empty when no label tells. */
  object: string;
  /** When its condition began, in Unix seconds, which its rule's `for` puts before it fired; null when the source does not say. */
  since: number | null;
};
/** `quiet` names the alerts of severity `none`, such as Watchdog, which fire on a healthy cluster. */
export type Firing = { alerts: Alert[]; quiet: string[] };

const FIRING = 'ALERTS{alertstate="firing"}';
// ALERTS is 1 for each alert; ALERTS_FOR_STATE holds when it began. A source without the second still gives its alerts.
export const FIRING_QUERY = `(ALERTS_FOR_STATE and ignoring (alertstate) ${FIRING}) or ignoring (alertstate) ${FIRING}`;

// The scrape adds its own pod to an alert about something else, such as kube-state-metrics to one on a Deployment, so
// the pod comes after the labels that only the metric sets.
const NAMESPACED = ["deployment", "statefulset", "daemonset", "job_name", "horizontalpodautoscaler", "persistentvolumeclaim"];

function objectOf(labels: Record<string, string>): string {
  const inNamespace = (name: string) => (labels.namespace ? `${labels.namespace}/${name}` : name);
  const named = NAMESPACED.find((label) => labels[label]);
  if (named) return inNamespace(labels[named]);
  if (labels.node) return labels.node;
  return labels.pod ? inNamespace(labels.pod) : labels.instance || labels.namespace || "";
}

const rank = ({ severity }: Alert) => (severity === "critical" ? 0 : severity === "warning" ? 1 : 2);

/** The alerts in the answer to FIRING_QUERY: critical first, then warning, then the rest, each the newest first. */
export function firing(answer: Answer): Firing {
  const all = answer.rows.map(({ labels, value }): Alert => {
    const since = Number(value);
    return { name: labels.alertname ?? "", severity: labels.severity ?? "", object: objectOf(labels), since: since > 1 ? since : null };
  });
  return {
    alerts: all.filter(({ severity }) => severity !== "none").sort((a, b) => rank(a) - rank(b) || (b.since ?? 0) - (a.since ?? 0)),
    quiet: [...new Set(all.filter(({ severity }) => severity === "none").map(({ name }) => name))].sort(),
  };
}

/** The alerts that `source`, the PromQL source of `context`, has firing now. */
export const readFiring = (context: string, source: HistorySource) =>
  invoke<Answer>("test_metrics_query", { context, source, query: FIRING_QUERY, variables: {} }).then(firing);
