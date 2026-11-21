import type { Column as ServerColumn, Row } from "../../../table";
import { STATUS, type Status } from "../../../theme/status";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import type { Column } from "../Table/Table";

// The same list as `healthy` in crates/binnacle-kube/src/store.rs, which sorts and filters the problems.
const HEALTHY = new Set(["Running", "Completed", "Succeeded", "Active", "Bound", "Available", "Ready"]);
const PENDING = /^(Pending|ContainerCreating|PodInitializing|Init:\d+\/\d+)$/;

export function statusOf(text: string): Status {
  if (HEALTHY.has(text)) return "ok";
  if (PENDING.test(text)) return "pend";
  if (text === "Terminating") return "term";
  if (text === "Unknown") return "unk";
  return "fail";
}

const UNITS = [
  ["y", 365 * 86400],
  ["d", 86400],
  ["h", 3600],
  ["m", 60],
] as const;

/** The time since `created`, in the largest unit, as kubectl shows it. */
export function age(created: string, now = Date.now()): string {
  if (!created) return "";
  const seconds = Math.max(0, Math.floor((now - Date.parse(created)) / 1000));
  const [unit, size] = UNITS.find(([, size]) => seconds >= size) ?? ["s", 1];
  return `${Math.floor(seconds / size)}${unit}`;
}

const text = (cell: unknown) => (cell == null ? "" : typeof cell === "object" ? JSON.stringify(cell) : String(cell));

/**
 * The columns `kubectl get` shows, from the server's column definitions, with a Namespace column after the name for
 * namespaced kinds. The Age cell is rendered from the creation time, as the server's one goes stale.
 */
export function listColumns(columns: ServerColumn[], namespaced: boolean): Column<Row>[] {
  const shown = columns.flatMap(({ name, type, priority }, index): Column<Row>[] => {
    if (priority !== 0) return [];
    if (name === "Name") return [{ key: name, header: name, name: true, sortable: true, render: (row) => row.name }];
    if (name === "Age") return [{ key: name, header: name, width: 64, numeric: true, sortable: true, render: (row) => age(row.created) }];
    if (name === "Status") {
      return [
        {
          key: name,
          header: name,
          width: 168,
          sortable: true,
          render: (row) => {
            const cell = text(row.cells[index]);
            const status = statusOf(cell);
            return (
              <span className="status" style={{ color: STATUS[status].color }}>
                <StatusIcon status={status} />
                {cell}
              </span>
            );
          },
        },
      ];
    }
    const numeric = type === "integer" || type === "number";
    return [{ key: name, header: name, numeric, width: numeric ? 80 : undefined, sortable: true, render: (row) => text(row.cells[index]) }];
  });
  if (!namespaced) return shown;
  const at = shown.findIndex((column) => column.key === "Name") + 1;
  // Not sortable: the store sorts by the server's columns, and breaks ties by namespace already.
  shown.splice(at, 0, { key: "Namespace", header: "Namespace", width: 128, render: (row) => row.namespace });
  return shown;
}
