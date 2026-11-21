// The contract of the list views whose rows live in Rust, see src-tauri/src/table.rs.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ConnectError } from "./App";
import type { Status } from "./theme/status";

export type Column = { name: string; type: string; format: string; priority: number };

/** Evaluated in Rust, crates/binnacle-kube/src/health.rs: `problem` counts the row as unhealthy. */
export type Health = { status: Status; problem: boolean };

/** The object an event is about, as its `involvedObject` names it; `namespace` is empty for a cluster-scoped one. */
export type Involved = { apiVersion: string; kind: string; namespace: string; name: string };

// `created` is the creationTimestamp: render the Age column from it, as its cell is stale. Likewise `lastSeen` (RFC
// 3339), which only event rows carry, with `involved`.
export type Row = {
  key: string;
  namespace: string;
  name: string;
  created: string;
  cells: unknown[];
  health: Health;
  lastSeen?: string;
  involved?: Involved;
};

// Updates leave out `columns` and `rows` when they did not change.
export type Window = { total: number; offset: number; columns?: Column[]; rows?: Row[] };

export type Sort = { column: string; descending?: boolean };

export type Filter = {
  text?: string;
  namespaces?: string[];
  // Equality-based label selector: `a=b,c!=d,e,!f`.
  labels?: string;
  column?: { name: string; values: string[] };
  /** Only the unhealthy rows. */
  problems?: boolean;
};

/** A watch failure leaves the rows as they are; the watch retries. */
export type Failure = { error: ConnectError };

/** Every `group`/`kind` object of `context`, in all namespaces. Rejects with a ConnectError. */
export function openTable(context: string, group: string, kind: string, onUpdate: (update: Window | Failure) => void): Promise<number> {
  const updates = new Channel<Window | Failure>();
  updates.onmessage = onUpdate;
  return invoke("open_table", { context, group, kind, updates });
}

// `limit` is the visible rows plus overscan.
export function tableWindow(view: number, offset: number, limit: number, sort?: Sort, filter?: Filter): Promise<Window> {
  return invoke("table_window", { view, offset, limit, sort, filter });
}

export function closeTable(view: number): Promise<void> {
  return invoke("close_table", { view });
}
