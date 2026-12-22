// The contract of the log views whose lines live in Rust, see src-tauri/src/logs.rs.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import type { Status } from "./theme/status";

/** The level a line logs at, as Rust reads it from its text; `other` for info, debug or no level. */
export type Level = "other" | "warn" | "error";

/** `seq` numbers the line among those the view received, and stays with it; `stream` indexes the streams of the window; `time` is RFC 3339 in UTC with 9 fraction digits; `rows` is more than 1 when the line wraps. */
export type LogLine = { seq: number; stream: number; time: string; text: string; level: Level; rows: number };

/**
 * `error` is why the last request failed, and the stream retries; `ended` means it read the end of the log.
 * `dropped` means its oldest lines left the full buffer.
 * `terminated` tells, for the log of a previous container, when it ended (RFC 3339) and with which exit code.
 */
export type StreamState = { pod: string; error?: string; ended: boolean; dropped: boolean; terminated?: { finishedAt: string; exitCode: number } };

/**
 * `lines` from `offset` of the `total` at the level, the widest `width` columns wide. The lines take `rows` rows, and
 * the first shown starts at `row`. `matches` lines contain the search; `received` counts the lines since the view
 * opened, also once the buffer is full. Updates of a view that does not follow leave the lines out.
 */
export type LogWindow = {
  total: number;
  rows: number;
  width: number;
  matches: number;
  received: number;
  offset?: number;
  row?: number;
  lines?: LogLine[];
  streams: StreamState[];
};

/** The `nth` line from 0 that contains the search, which starts at `row`. */
export type LogMatch = { nth: number; row: number };

/** The lines at `level` or above, of which those that contain `search` are matches; `cols` is the columns a wrapped line fills before the next row, 0 when lines do not wrap. */
export type LogQuery = { level: Level; search: string; cols: number };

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

/**
 * `limit` lines from the one that holds `row`; a `row` of null asks for the last ones, and keeps sending them as lines
 * arrive. The window arrives on the channel `openLogs` gave, after the updates before it.
 */
export function logWindow(view: number, row: number | null, limit: number, query: LogQuery): Promise<void> {
  return invoke("log_window", { view, row, limit, query });
}

/** The `nth` line that contains `query.search`, counted back from the last when negative and around past either end; null when none does. */
export function logMatch(view: number, query: LogQuery, nth: number): Promise<LogMatch | null> {
  return invoke("log_match", { view, query, nth });
}

/** Asks where to save the lines `query` picks; false when the user cancels. */
export function saveLogs(view: number, query: LogQuery, name: string): Promise<boolean> {
  return invoke("save_logs", { view, query, name });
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
