import type { Column, Counts, Filter, Row, Sort } from "./table";
import type { Status } from "./theme/status";

/** A release as the `helm_releases` command lists it. */
export type Release = { name: string; namespace: string; revision: string; updated: string; status: string; chart: string; appVersion: string };
/** A revision as the `helm_history` command lists it, oldest first. */
export type Revision = { revision: number; updated: string; status: string; chart: string; appVersion: string; description: string };

/** The chart name in helm's `<chart>-<version>`: up to the first dash before a digit. */
export const chartName = (chart: string) => chart.match(/^(.*?)-v?\d/)?.[1] ?? chart;

/** helm prints its own time formats; their first 19 characters are the date and the time to the second. */
export const helmTime = (updated: string) => updated.slice(0, 19).replace("T", " ");

// Superseded and uninstalled revisions are history, not problems.
const STATUS: Record<string, Status> = { deployed: "ok", failed: "fail", unknown: "fail", superseded: "unk", uninstalled: "unk" };
export const helmStatus = (text: string): Status => STATUS[text] ?? "pend";

const column = (name: string, type = "string", format = ""): Column => ({ name, type, format, priority: 0 });
export const RELEASE_COLUMNS = [column("Name", "string", "name"), column("Status"), column("Chart"), column("App version"), column("Revision", "integer"), column("Updated")];

export const releaseRow = ({ name, namespace, revision, updated, status, chart, appVersion }: Release): Row => ({
  key: `${namespace}/${name}`,
  namespace,
  name,
  created: "",
  cells: [name, status.charAt(0).toUpperCase() + status.slice(1), chart, appVersion, revision, helmTime(updated).slice(0, 16)],
  health: { status: helmStatus(status), problem: helmStatus(status) === "fail" },
  managedBy: "",
});

const SEVERITY: Status[] = ["fail", "pend", "unk", "ok"];

/** Whether every term of the filter text matches: `name:`, `ns:` and `status:` as in the other lists, or any word. */
function matches({ name, namespace, cells }: Row, text: string) {
  return text
    .toLowerCase()
    .split(/\s+/)
    .every((term) => {
      const [, key, value] = term.match(/^(name|ns|namespace|status):(.*)$/) ?? [];
      const fields = key === "name" ? [name] : key === "status" ? [cells[1]] : key ? [namespace] : [name, namespace, ...cells];
      return fields.some((field) => String(field).toLowerCase().includes(value ?? term));
    });
}

/** The rows of the releases in `namespace` or all of them, filtered and sorted as Rust does the rows of the other lists. */
export function releaseRows(releases: Release[], namespace: string | undefined, filter: Filter, sort: Sort): { rows: Row[]; all: number; counts: Counts } {
  const all = releases.filter((release) => !namespace || release.namespace === namespace).map(releaseRow);
  const at = RELEASE_COLUMNS.findIndex(({ name }) => name === sort.column);
  const compare = (a: Row, b: Row) =>
    sort.column === "Status"
      ? SEVERITY.indexOf(a.health.status) - SEVERITY.indexOf(b.health.status)
      : String(a.cells[at]).localeCompare(String(b.cells[at]), undefined, { numeric: true });
  const rows = all
    .filter((row) => matches(row, filter.text?.trim() ?? "") && (!filter.problems || row.health.problem) && (!filter.status || row.health.status === filter.status))
    .sort((a, b) => (sort.descending ? -1 : 1) * compare(a, b) || a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
  const statuses: Counts["statuses"] = {};
  for (const { health } of all) statuses[health.status] = (statuses[health.status] ?? 0) + 1;
  return { rows, all: all.length, counts: { statuses, problems: statuses.fail ?? 0, managers: {}, values: {} } };
}
