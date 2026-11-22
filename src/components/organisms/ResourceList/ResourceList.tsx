import { useEffect, useId, useRef, type ReactNode } from "react";
import { entryKey, type Entry, type Column as ServerColumn, type Filter, type Sort } from "../../../table";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { FilterChips } from "../../molecules/FilterChips/FilterChips";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { ROW_HEIGHT, Table } from "../Table/Table";
import { entryColumns, listColumns } from "./columns";
import "./ResourceList.css";

type Props = {
  /** The kind in the plural, as the sidebar names it. */
  label: string;
  columns: ServerColumn[];
  /** The entries from `offset` of `total`. */
  rows: Entry[];
  offset: number;
  total: number;
  /** The rows that pass the filter. */
  count: number;
  /** The rows `hideToggle` hides. */
  hidden?: number;
  /** The label of the toggle that hides some rows, such as the completed pods or the Helm release Secrets. */
  hideToggle?: string;
  loading?: boolean;
  error?: string;
  /** Shown above the rows, such as why the cluster is unreachable. */
  notice?: ReactNode;
  sort: Sort;
  onSort: (sort: Sort) => void;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  /** Offers Warnings and All on the Type column, for events. */
  warningFilter?: boolean;
  /** Why the label selector is not valid. */
  labelError?: string;
  /** Pods and nodes: shows their CPU and memory use. */
  metrics?: boolean;
  /** Pods only: lists them by owner. */
  grouped?: boolean;
  onGrouped?: (grouped: boolean) => void;
  selectedKey?: string;
  onSelect: (key: string) => void;
  /** The Managed by kinds of all the rows, "" for none, which the Managed by filter offers. */
  managers?: string[];
  /** The rows the list shows next: the visible ones plus overscan. */
  onRange: (offset: number, limit: number) => void;
};

// Rows rendered above and below the visible ones; the window moves in steps of STEP rows to ask Rust less often.
const OVERSCAN = 20;
const STEP = 10;

/** A virtual list of the objects of one kind: Rust filters and sorts them, and sends the window it shows. */
export function ResourceList(props: Props) {
  const { label, columns, rows, offset, total, count, hidden = 0, loading, error, notice, sort, onSort, filter, onFilter, warningFilter, labelError } = props;
  const { grouped, onGrouped, hideToggle, selectedKey, onSelect, managers = [], metrics } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const onRange = useRef(props.onRange);
  onRange.current = props.onRange;
  const labelErrorId = useId();

  useEffect(() => {
    const element = scroller.current!;
    const report = () => {
      const first = Math.floor(element.scrollTop / ROW_HEIGHT);
      const start = Math.max(0, Math.floor(first / STEP) * STEP - OVERSCAN);
      onRange.current(start, first - start + Math.ceil(element.clientHeight / ROW_HEIGHT) + STEP + OVERSCAN);
    };
    report();
    element.addEventListener("scroll", report, { passive: true });
    const resize = new ResizeObserver(report);
    resize.observe(element);
    return () => {
      element.removeEventListener("scroll", report);
      resize.disconnect();
    };
  }, []);

  const shown = listColumns(
    columns,
    rows.some((entry) => ("group" in entry ? entry.group.namespace : entry.namespace)),
    metrics,
  );
  const sortable = shown.filter((column) => column.sortable);
  const filtered = !!(filter.text || filter.labels || filter.problems || filter.column || filter.managedBy !== undefined || (filter.hideCompleted && hidden > 0));

  return (
    <section className={grouped ? "rlist grouped" : "rlist"} aria-label={label}>
      <div className="rlist-bar" data-region="list-toolbar">
        <Input
          type="search"
          className="rlist-text"
          aria-label={`Filter ${label}`}
          placeholder="Filter by name, namespace or column"
          value={filter.text ?? ""}
          onChange={(e) => onFilter({ ...filter, text: e.target.value })}
        />
        <Input
          className="rlist-labels"
          aria-label="Label selector"
          placeholder="app=web,tier!=db"
          value={filter.labels ?? ""}
          aria-invalid={!!labelError}
          aria-describedby={labelError ? labelErrorId : undefined}
          onChange={(e) => onFilter({ ...filter, labels: e.target.value })}
        />
        {columns.some((column) => column.name === "Status") && (
          <FilterChips
            label="Status"
            options={[
              { value: "all", label: "All" },
              { value: "problems", label: "Problems", status: "fail" },
            ]}
            value={filter.problems ? "problems" : "all"}
            onChange={(value) => onFilter({ ...filter, problems: value === "problems" })}
          />
        )}
        {warningFilter && (
          <FilterChips
            label="Type"
            options={[
              { value: "all", label: "All" },
              { value: "warnings", label: "Warnings", status: "pend" },
            ]}
            value={filter.column ? "warnings" : "all"}
            onChange={(value) => onFilter({ ...filter, column: value === "warnings" ? { name: "Type", values: ["Warning"] } : undefined })}
          />
        )}
        {onGrouped && (
          <>
            <Segmented
              label="View"
              options={[
                { value: "flat", label: "Flat" },
                { value: "owner", label: "By owner" },
              ]}
              value={grouped ? "owner" : "flat"}
              onChange={(value) => onGrouped(value === "owner")}
            />
          </>
        )}
        {(managers.length > 0 || filter.managedBy !== undefined) && (
          <select
            className="rlist-sort"
            aria-label="Managed by"
            value={filter.managedBy ?? "*"}
            onChange={(e) => onFilter({ ...filter, managedBy: e.target.value === "*" ? undefined : e.target.value })}
          >
            <option value="*">Managed by anything</option>
            {/* The chosen kind stays offered after its last row goes. */}
            {[...new Set([...managers, filter.managedBy ?? ""])].map((kind) => (
              <option key={kind} value={kind}>
                {kind ? `Managed by ${kind}` : "Managed by nothing known"}
              </option>
            ))}
          </select>
        )}
        {hideToggle && (
          <Button size="sm" variant="ghost" aria-pressed={!!filter.hideCompleted} onClick={() => onFilter({ ...filter, hideCompleted: !filter.hideCompleted })}>
            {hideToggle}
            {filter.hideCompleted && <span className="rlist-hidden">{hidden} hidden</span>}
          </Button>
        )}
        {/* The headers sort with the mouse; this sorts with the keyboard and keeps the rows first in the list region. */}
        {sortable.length > 0 && (
          <select
            className="rlist-sort"
            aria-label="Sort by"
            value={`${sort.column}:${!!sort.descending}`}
            onChange={(e) => {
              const [column, descending] = e.target.value.split(":");
              onSort({ column, descending: descending === "true" });
            }}
          >
            {sortable.flatMap(({ key }) => [
              <option key={`${key}:false`} value={`${key}:false`}>
                {key === "Status" ? "Status, problems first" : key}
              </option>,
              <option key={`${key}:true`} value={`${key}:true`}>
                {key === "Status" ? "Status, healthy first" : `${key}, descending`}
              </option>,
            ])}
          </select>
        )}
        <span className="rlist-count" aria-live="polite">
          {loading ? "Loading" : `${count} ${label}`}
        </span>
      </div>
      {labelError && (
        <p id={labelErrorId} className="rlist-error" role="alert">
          {labelError}
        </p>
      )}
      {notice}
      {/* A failure after rows arrived keeps them on screen; the watch retries. */}
      {error && rows.length > 0 && (
        <p className="rlist-error" role="alert">
          {error}
        </p>
      )}
      <div ref={scroller} className="rlist-rows" data-region="list">
        <Table
          label={label}
          columns={entryColumns(shown)}
          rows={rows}
          rowKey={entryKey}
          expanded={grouped ? (entry) => ("group" in entry ? entry.group.expanded : undefined) : undefined}
          selectedKey={selectedKey}
          onSelect={onSelect}
          loading={loading}
          error={rows.length > 0 ? undefined : error}
          empty={filtered ? `No ${label} match the filters.` : `No ${label} in this cluster.`}
          sort={{ key: sort.column, descending: sort.descending }}
          onSort={(column) => onSort({ column, descending: column === sort.column && !sort.descending })}
          offset={offset}
          total={total}
        />
      </div>
    </section>
  );
}
