// The contract of the list views whose rows live in Rust, see src-tauri/src/table.rs.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ConnectError } from "./App";
import type { Problems, Status } from "./theme/status";

export type Column = { name: string; type: string; format: string; priority: number };

/**
 * Evaluated in Rust, crates/binnacle-kube/src/health.rs: `problem` counts the row as unhealthy, and `label` replaces the
 * Status cell, such as Not ready for a pod the server calls Running, or stands for the one a workload does not have.
 */
export type Health = { status: Status; problem: boolean; label?: string };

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
  /** The kind of what manages or deployed it, see src/provenance.ts; empty for none. */
  managedBy: string;
  lastSeen?: string;
  involved?: Involved;
  /** Pods and nodes: the CPU in cores and memory in bytes they use, left out without metrics. */
  usage?: { cpu: number; memory: number };
  /** Pods and nodes: a pod's limits when every container sets one, a node's allocatable. */
  limits?: { cpu: number | null; memory: number | null };
};

/** The rows of one owner, `namespace/Kind/name`; `kind` is empty for the rows without an owner. */
export type Group = {
  key: string;
  namespace: string;
  kind: string;
  name: string;
  rows: number;
  problems: number;
  statuses: Partial<Record<Status, number>>;
  expanded: boolean;
};

/** One line of a list: a row, or grouped, the summary of a group. */
export type Entry = Row | { group: Group };

export const entryKey = (entry: Entry) => ("group" in entry ? entry.group.key : entry.key);

/** What the filter chips count, over every row; Rust keeps them as rows come and go. */
export type Counts = {
  statuses: Partial<Record<Status, number>>;
  problems: number;
  /** Per Managed by kind, "" for the rows with none. */
  managers: Record<string, number>;
  /** Per value of the column the kind's chips filter by: an event's Type, an Argo CD Application's Sync. */
  values: Record<string, number>;
  /** Events only: the rows received, new or changed, which tells how many arrived while the list holds still. */
  received?: number;
};

/**
 * The sidebar badge of a list's rows, as crates/binnacle-kube/src/snapshot.rs makes it: the problems in the colour of
 * the worst, or else the rows at their limit. A problem is Failing, Unknown or stuck Pending, so the problems beyond
 * the Unknown rows are stuck Pending ones.
 */
export function badgeOf({ statuses, problems }: Counts): Problems | undefined {
  if (problems > 0) return { status: statuses.fail ? "fail" : problems > (statuses.unk ?? 0) ? "pend" : "unk", count: problems };
  return statuses.limit ? { status: "limit", count: statuses.limit } : undefined;
}

// `total` counts the entries, `count` the rows that pass the filter, `all` every row, `hidden` the rows it hides by default:
// completed pods, Helm release Secrets. `remaining` is set while the first list pages in: the rows not received yet, as
// the server estimates them. Updates leave out `columns`, `rows` and `counts` when they did not change. `asked` marks the
// window `tableWindow` asked for.
export type Window = {
  asked?: true;
  total: number;
  offset: number;
  count: number;
  all: number;
  hidden: number;
  remaining?: number;
  columns?: Column[];
  rows?: Entry[];
  counts?: Counts;
};

export type Sort = { column: string; descending?: boolean };

export type Filter = {
  /** The filter box: words, `name:`, `ns:`, `node:`, `status:`, `label:` and `k=v` terms, parsed in Rust (store.rs). */
  text?: string;
  namespaces?: string[];
  column?: { name: string; values: string[] };
  /** Only the unhealthy rows. */
  problems?: boolean;
  hideCompleted?: boolean;
  /** Only the rows whose Managed by is this kind, "" for the rows with none. */
  managedBy?: string;
  /** Only the rows of this health. */
  status?: Status;
};


/** Groups the rows by owner; the expanded groups show their rows. */
export type Grouping = { expanded: string[] };

/** Why a watch is down; times in ms since the Unix epoch. Its rows stay as of `since`. */
export type Outage = { error: ConnectError; attempt: number; since: number; retryAt: number };

/** An outage of the watch, which retries; its end; or an update the view could not read. */
export type Notice = { outage: Outage } | { live: true } | { error: ConnectError };

/** Every `group`/`kind` object of `context`, in `namespace` for a namespaced kind, else in all namespaces. Rejects with a
 * ConnectError. */
export function openTable(
  context: string,
  group: string,
  kind: string,
  namespace: string | undefined,
  onUpdate: (update: Window | Notice) => void,
): Promise<number> {
  const updates = new Channel<Window | Notice>();
  updates.onmessage = onUpdate;
  return invoke("open_table", { context, group, kind, namespace, updates });
}

// `limit` is the visible rows plus overscan. The window arrives on the channel `openTable` gave, after the updates before it.
export function tableWindow(view: number, offset: number, limit: number, sort?: Sort, filter?: Filter, grouping?: Grouping): Promise<void> {
  return invoke("table_window", { view, offset, limit, sort, filter, grouping });
}

export function closeTable(view: number): Promise<void> {
  return invoke("close_table", { view });
}
