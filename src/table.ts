// The contract of the list views whose rows live in Rust, see src-tauri/src/table.rs.
import { Channel, invoke } from "@tauri-apps/api/core";

export type Column = { name: string; type: string; format: string; priority: number };

// `created` is the creationTimestamp: render the Age column from it, as its cell is stale.
export type Row = { key: string; namespace: string; name: string; created: string; cells: unknown[] };

// Updates leave out `columns` and `rows` when they did not change.
export type Window = { total: number; offset: number; columns?: Column[]; rows?: Row[] };

export type Sort = { column: string; descending?: boolean };

export type Filter = {
  text?: string;
  namespaces?: string[];
  // Equality-based label selector: `a=b,c!=d,e,!f`.
  labels?: string;
  column?: { name: string; values: string[] };
};

export function openTable(onUpdate: (update: Window) => void): Promise<number> {
  const updates = new Channel<Window>();
  updates.onmessage = onUpdate;
  return invoke("open_table", { updates });
}

// `limit` is the visible rows plus overscan.
export function tableWindow(view: number, offset: number, limit: number, sort?: Sort, filter?: Filter): Promise<Window> {
  return invoke("table_window", { view, offset, limit, sort, filter });
}

export function closeTable(view: number): Promise<void> {
  return invoke("close_table", { view });
}
