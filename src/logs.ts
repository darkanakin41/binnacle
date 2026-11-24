// The contract of the log views whose lines live in Rust, see src-tauri/src/logs.rs.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import type { Status } from "./theme/status";

/** `stream` indexes the streams of the window; `time` is RFC 3339 in UTC with 9 fraction digits. */
export type LogLine = { stream: number; time: string; text: string };

/** `error` is why the last request failed, and the stream retries; `ended` means it read the end of the log. */
export type StreamState = { pod: string; error?: string; ended: boolean };

/**
 * `lines` from `offset` of the `total` that contain the search, the widest `width` columns wide. Updates of a view that
 * does not follow leave the lines out.
 */
export type LogWindow = { total: number; width: number; offset?: number; lines?: LogLine[]; streams: StreamState[] };

export type LogPod = { name: string; created: string; node: string; status: Status; problem: boolean };

export type Order = "newest" | "problems";

/** `maxStreams` is 5 by default, and Rust allows 20 at most. */
export type LogOptions = { container?: string; previous: boolean; tail?: number; maxStreams?: number };

/** The pods of `namespace` that the label `selector` matches, in `order`. Rejects with a ConnectError. */
export function logPods(context: string, namespace: string, selector: string, order: Order): Promise<LogPod[]> {
  return invoke("log_pods", { context, namespace, selector, order });
}

/** Follows the logs of the first `options.maxStreams` of `pods`. Rejects with a ConnectError. */
export function openLogs(context: string, namespace: string, pods: string[], options: LogOptions, onUpdate: (update: LogWindow) => void): Promise<number> {
  const updates = new Channel<LogWindow>();
  updates.onmessage = onUpdate;
  return invoke("open_logs", { context, namespace, pods, options, updates });
}

/** An `offset` of null asks for the last `limit` lines, and keeps sending them as lines arrive. */
export function logWindow(view: number, offset: number | null, limit: number, search: string): Promise<LogWindow> {
  return invoke("log_window", { view, offset, limit, search });
}

/** Asks where to save the lines that contain `search`; false when the user cancels. */
export function saveLogs(view: number, search: string, name: string): Promise<boolean> {
  return invoke("save_logs", { view, search, name });
}

export function closeLogs(view: number): Promise<void> {
  return invoke("close_logs", { view });
}

type Spec = { containers?: { name: string }[] };

/** The container names of a pod, or of the pods a workload's template makes. */
export function containersOf(object: KubeObject): string[] {
  const spec = object.spec as (Spec & { template?: { spec?: Spec } }) | undefined;
  return (spec?.containers ?? spec?.template?.spec?.containers ?? []).map(({ name }) => name);
}

type Expression = { key: string; operator: string; values?: string[] };
const OPERATORS: Partial<Record<string, (key: string, values: string) => string>> = {
  In: (key, values) => `${key} in (${values})`,
  NotIn: (key, values) => `${key} notin (${values})`,
  Exists: (key) => key,
  DoesNotExist: (key) => `!${key}`,
};

/**
 * The label selector of a workload's pods, `a=b,c in (d,e),!f`, or undefined for an object without one, an empty one
 * or one with an operator it does not know.
 */
export function selectorOf(object: KubeObject): string | undefined {
  const selector = (object.spec as { selector?: { matchLabels?: Record<string, string>; matchExpressions?: Expression[] } } | undefined)?.selector;
  const expressions = (selector?.matchExpressions ?? []).map(({ key, operator, values = [] }) => OPERATORS[operator]?.(key, values.join(",")));
  const parts = [...Object.entries(selector?.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`), ...expressions];
  if (parts.length === 0 || parts.includes(undefined)) return undefined;
  return parts.join(",");
}
