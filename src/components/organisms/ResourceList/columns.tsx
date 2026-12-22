import type { ReactNode } from "react";
import type { Entry, Group, Column as ServerColumn, Row } from "../../../table";
import { formatCpu, formatMemory } from "../../../metrics";
import { STATUS, type Status } from "../../../theme/status";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { MiddleCut } from "../../atoms/MiddleCut/MiddleCut";
import { UsageMeter } from "../../molecules/UsageMeter/UsageMeter";
import type { Column } from "../Table/Table";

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

/** A time as a distance from now, `in 67d` or `2d ago`. */
export function relative(time: string, now = Date.now()): string {
  const at = Date.parse(time);
  return at > now ? `in ${age(new Date(now).toISOString(), at)}` : `${age(time, now)} ago`;
}

/** The widths of the text columns that need more or less than TEXT_WIDTH. An event's Message shares the room with the name. */
const WIDTHS: Record<string, number | undefined> = { Ready: 72, Restarts: 120, Type: 104, Capacity: 88, Suspend: 80, Object: 200, Message: undefined, Hosts: 200, Chart: 208, "App version": 104, Updated: 128, "Port(s)": 160 };
const TEXT_WIDTH = 136;

const text = (cell: unknown) => (cell == null ? "" : typeof cell === "object" ? JSON.stringify(cell) : String(cell));

/**
 * The columns `kubectl get` shows, and a pod's Node, from the server's column definitions, Status first, with a
 * Namespace column after the name for namespaced kinds and a Managed by column before the age, after the CPU and Memory
 * columns of pods and nodes with `metrics`. The Age cell is rendered from the creation time, as the server's one goes stale, and so is an event's Last
 * Seen.
 */
export function listColumns(columns: ServerColumn[], namespaced: boolean, metrics = false): Column<Row>[] {
  const shown = columns.flatMap(({ name, type, format, priority }, index): Column<Row>[] => {
    if (priority !== 0 && name !== "Node") return [];
    if (name === "Name") return [{ key: name, header: name, name: true, sortable: true, render: (row) => <MiddleCut text={row.name} /> }];
    if (name === "Age") return [{ key: name, header: name, width: 64, numeric: true, sortable: true, render: (row) => age(row.created) }];
    if (name === "Last Seen") {
      return [
        { key: name, header: name, width: 80, numeric: true, sortable: true, render: (row) => (row.lastSeen ? age(row.lastSeen) : text(row.cells[index])) },
      ];
    }
    if (name === "Status") {
      return [
        {
          key: name,
          header: name,
          width: 168,
          sortable: true,
          render: (row) => {
            const { status, label } = row.health;
            return (
              <span className="status" style={{ color: STATUS[status].color }}>
                <StatusIcon status={status} />
                {label ?? text(row.cells[index])}
              </span>
            );
          },
        },
      ];
    }
    // Such as the expiry of a Certificate, RFC 3339.
    if (format === "date-time") {
      return [{ key: name, header: name, width: 96, numeric: true, sortable: true, render: (row) => (typeof row.cells[index] === "string" ? relative(row.cells[index]) : "") }];
    }
    const numeric = type === "integer" || type === "number";
    return [{ key: name, header: name, numeric, width: numeric ? 80 : name in WIDTHS ? WIDTHS[name] : TEXT_WIDTH, sortable: true, render: (row) => (name === "Object" ? <MiddleCut text={text(row.cells[index])} /> : text(row.cells[index])) }];
  });
  if (shown.length === 0) return shown;
  const statusAt = shown.findIndex((column) => column.key === "Status");
  if (statusAt > 0) shown.unshift(...shown.splice(statusAt, 1));
  const ageAt
 = shown.findIndex((column) => column.key === "Age");
  // Not sortable: it is not a server column.
  shown.splice(ageAt < 0 ? shown.length : ageAt, 0, { key: "Managed by", header: "Managed by", width: 120, render: (row) => row.managedBy });
  if (metrics) {
    // Not sortable: the store sorts by the server's columns.
    shown.splice(
      ageAt < 0 ? shown.length - 1 : ageAt,
      0,
      { key: "CPU", header: "CPU", width: 116, numeric: true, render: (row) => <UsageMeter value={row.usage?.cpu} limit={row.limits?.cpu} format={formatCpu} /> },
      { key: "Memory", header: "Memory", width: 128, numeric: true, render: (row) => <UsageMeter value={row.usage?.memory} limit={row.limits?.memory} format={formatMemory} /> },
    );
  }
  if (!namespaced) return shown;
  const at = shown.findIndex((column) => column.key === "Name") + 1;
  // Not sortable: the store sorts by the server's columns, and breaks ties by namespace already.
  shown.splice(at, 0, { key: "Namespace", header: "Namespace", width: 120, render: (row) => row.namespace });
  return shown;
}

/** The columns for a grouped list: a group shows its owner under Name and a summary of its rows under Status. */
export function entryColumns(columns: Column<Row>[]): Column<Entry>[] {
  return columns.map((column) => ({
    ...column,
    render: (entry) => ("group" in entry ? groupCell(column.key, entry.group) : column.render(entry)),
  }));
}

function groupCell(key: string, group: Group): ReactNode {
  if (key === "Namespace") return group.namespace;
  if (key === "Name") {
    return (
      <span className="rgroup">
        <span className="chev" aria-hidden="true" />
        <span className="kind">{group.kind || "No owner"}</span> <MiddleCut text={group.name} />
      </span>
    );
  }
  if (key !== "Status") return null;
  const notOk = (Object.entries(group.statuses) as [Status, number][]).filter(([status]) => status !== "ok");
  return (
    <span className="rgroup-sum">
      {group.rows} pods
      {notOk.map(([status, count]) => (
        <span key={status} className="status" style={{ color: STATUS[status].color }}>
          <StatusIcon status={status} small />
          {count} {STATUS[status].label.toLowerCase()}
        </span>
      ))}
    </span>
  );
}
