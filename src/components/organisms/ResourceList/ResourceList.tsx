import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { editable } from "../../../keyboard/keys";
import { entryKey, type Counts, type Entry, type Column as ServerColumn, type Filter, type Sort } from "../../../table";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { ExternalLink } from "../../atoms/ExternalLink/ExternalLink";
import { Input } from "../../atoms/Input/Input";
import { Kbd } from "../../atoms/Kbd/Kbd";
import { FilterChips } from "../../molecules/FilterChips/FilterChips";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { ROW_HEIGHT, Table } from "../Table/Table";
import { entryColumns, listColumns } from "./columns";
import { FIRST_USE } from "./firstUse";
import "./ResourceList.css";

type Props = {
  /** The kind in the plural, as the sidebar names it. */
  label: string;
  /** `<API group>/<Kind>`, which picks the first-use text of an empty list. */
  kind?: string;
  /** Where the rows come from, for the empty states: the cluster, and the namespace of the context bar, if any. */
  cluster: string;
  namespace?: string;
  columns: ServerColumn[];
  /** The entries from `offset` of `total`. */
  rows: Entry[];
  offset: number;
  total: number;
  /** The rows that pass the filter. */
  count: number;
  /** Every row, before the filter. */
  all?: number;
  /** While the first list pages in: the rows not received yet, as the server estimates them. */
  remaining?: number;
  /** The rows `hideToggle` hides. */
  hidden?: number;
  /** The label of the toggle that hides some rows, such as the completed pods or the Helm release Secrets. */
  hideToggle?: string;
  loading?: boolean;
  error?: string;
  /** Shown above the rows, such as why the cluster is unreachable. */
  notice?: ReactNode;
  /** At the end of the toolbar, such as the button that creates an object of the kind. */
  actions?: ReactNode;
  sort: Sort;
  onSort: (sort: Sort) => void;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  /** The column whose values the chips filter by, with their counts: an event's Type, an Application's Sync. */
  facet?: string;
  /** Why a `label:` term of the filter is not valid. */
  labelError?: string;
  /** Searches every cluster for the filter text. */
  onSearch?: (text: string) => void;
  /** Pods and nodes: shows their CPU and memory use. */
  metrics?: boolean;
  /** Pods only: lists them by owner. */
  grouped?: boolean;
  onGrouped?: (grouped: boolean) => void;
  selectedKey?: string;
  onSelect: (key: string) => void;
  /** Opens the menu of the actions of a row. */
  onMenu?: (key: string, row: HTMLElement, at: { x: number; y: number }) => void;
  /** What the chips count. */
  counts?: Counts;
  /** Holds the rows still while the user reads below the top, and tells: for events, which arrive at the top. */
  onHold?: (held: boolean) => void;
  /** Esc on the rows: closes the detail of the selected row. */
  onClose?: () => void;
  /** The rows the list shows next: the visible ones plus overscan, none while its tab is hidden. */
  onRange: (offset: number, limit: number) => void;
};

// Rows rendered above and below the visible ones; the window moves in steps of STEP rows to ask Rust less often.
const OVERSCAN = 20;
const STEP = 10;

// The health chips, by severity; Problems also offers the unhealthy ones together. The names match `status:` terms.
const STATUS_CHIPS: [Status, string][] = [
  ["fail", "Failing"],
  ["pend", "Pending"],
  ["term", "Terminating"],
  ["unk", "Unknown"],
  ["limit", "At limit"],
];
const NO_COUNTS: Counts = { statuses: {}, problems: 0, managers: {}, values: {} };

/** A virtual list of the objects of one kind: Rust filters and sorts them, and sends the window it shows. */
export function ResourceList(props: Props) {
  const { label, columns, rows, offset, total, count, hidden = 0, loading, error, notice, sort, onSort, filter, onFilter, facet, labelError } = props;
  const { grouped, onGrouped, hideToggle, selectedKey, onSelect, counts = NO_COUNTS, metrics, kind, cluster, namespace, all = 0, remaining = 0 } = props;
  const { onSearch, onClose, onMenu, actions } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const live = useRef({ onRange: props.onRange, onHold: props.onHold, received: counts.received ?? 0 });
  live.current = { onRange: props.onRange, onHold: props.onHold, received: counts.received ?? 0 };
  const labelErrorId = useId();
  const [elapsed, setElapsed] = useState(0);
  // What `counts.received` was when the hold began.
  const [heldAt, setHeldAt] = useState<number>();
  const arrived = heldAt === undefined ? 0 : (counts.received ?? 0) - heldAt;

  useEffect(() => {
    if (!loading) return;
    const start = Date.now();
    setElapsed(0);
    const tick = setInterval(() => setElapsed(Date.now() - start), 100);
    return () => clearInterval(tick);
  }, [loading]);

  useEffect(() => {
    const element = scroller.current!;
    let held = false;
    let [left, top] = [0, 0];
    const report = () => {
      // In a hidden tab.
      if (element.clientHeight === 0) return live.current.onRange(0, 0);
      const first = Math.floor(element.scrollTop / ROW_HEIGHT);
      const start = Math.max(0, Math.floor(first / STEP) * STEP - OVERSCAN);
      const { onRange, onHold, received } = live.current;
      onRange(start, first - start + Math.ceil(element.clientHeight / ROW_HEIGHT) + STEP + OVERSCAN);
      // Below the top, rows that arrive on top would push the ones being read down.
      if (onHold && held !== element.scrollTop > 0) {
        held = !held;
        setHeldAt(held ? received : undefined);
        onHold(held);
      }
    };
    const scrolled = () => {
      [left, top] = [element.scrollLeft, element.scrollTop];
      report();
    };
    report();
    element.addEventListener("scroll", scrolled, { passive: true });
    const resize = new ResizeObserver(() => {
      // The workspace takes the content of a hidden tab out of the page, which resets its scroll position.
      if (element.clientHeight > 0) element.scrollTo(left, top);
      report();
    });
    resize.observe(element);
    return () => {
      element.removeEventListener("scroll", scrolled);
      resize.disconnect();
    };
  }, []);

  const shown = listColumns(
    columns,
    rows.some((entry) => ("group" in entry ? entry.group.namespace : entry.namespace)),
    metrics,
  );
  const sortable = shown.filter((column) => column.sortable);
  // Hiding the completed pods is the default view, not a filter the user set.
  const narrowed = !!(filter.text || filter.problems || filter.status || filter.column || filter.managedBy !== undefined);
  const filtered = narrowed || !!(filter.hideCompleted && hidden > 0);
  const clear = () => onFilter({ ...filter, text: undefined, problems: undefined, status: undefined, column: undefined, managedBy: undefined });
  // A chosen value stays offered after its last row goes.
  const offered = (counted: Record<string, number>, chosen?: string) => [...new Set([...Object.keys(counted), ...(chosen === undefined ? [] : [chosen])])];
  // None goes last.
  const managers = offered(counts.managers, filter.managedBy).sort((a, b) => Number(a === "") - Number(b === ""));
  const values = offered(counts.values, filter.column?.values[0]);
  const about = kind ? FIRST_USE[kind] : undefined;
  const empty = filtered ? (
    <div className="rlist-empty">
      <h3>No {label} match {filter.text || "the filters"}</h3>
      <p>
        The filter ran on {all} {label} in {namespace ?? "all namespaces"} of {cluster}.
      </p>
      <div className="rlist-empty-actions">
        <Button size="sm" onClick={clear}>
          Clear filter <Kbd>Esc</Kbd>
        </Button>
        {onSearch && filter.text && (
          <Button size="sm" variant="ghost" onClick={() => onSearch(filter.text!)}>
            Search all clusters <Kbd>Ctrl K</Kbd>
          </Button>
        )}
      </div>
    </div>
  ) : about ? (
    <div className="rlist-empty">
      <h3>No {label} yet</h3>
      <p>{about.text}</p>
      <div className="rlist-empty-actions">
        <ExternalLink className="btn sm ghost" href={about.docs}>
          Kubernetes docs
        </ExternalLink>
      </div>
    </div>
  ) : (
    `No ${label} in this cluster.`
  );

  return (
    <section
      className={grouped ? "rlist grouped" : "rlist"}
      aria-label={label}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || editable(e.target)) return;
        if (e.key === "/") {
          e.preventDefault();
          e.currentTarget.querySelector<HTMLInputElement>(".rlist-text")?.focus();
        } else if (e.key === "Escape") {
          onClose?.();
          if (narrowed) clear();
        } else if (e.key === "r") {
          // The notice's retry, while the cluster is down.
          e.currentTarget.querySelector<HTMLButtonElement>('.outage button[aria-keyshortcuts="r"]')?.click();
        }
      }}
    >
      <div className="rlist-bar" data-region="list-toolbar">
        <Input
          type="search"
          className="rlist-text"
          aria-label={`Filter ${label}`}
          placeholder="Filter by name, label or node"
          title="name:, ns:, node:, status: or label: before a value, app=web for a label, or any word"
          value={filter.text ?? ""}
          aria-invalid={!!labelError}
          aria-describedby={labelError ? labelErrorId : undefined}
          onChange={(e) => onFilter({ ...filter, text: e.target.value })}
          onKeyDown={(e) => {
            if (!filtered) return;
            if (e.key === "Escape") {
              // Keeps the focus here rather than going back to the list.
              e.preventDefault();
              clear();
            } else if (onSearch && filter.text && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
              e.preventDefault();
              e.stopPropagation();
              onSearch(filter.text);
            }
          }}
        />
        {columns.some((column) => column.name === "Status") && (
          <FilterChips
            label="Status"
            options={[
              { value: "all", label: "All", count: all },
              { value: "problems", label: "Problems", status: "fail", count: counts.problems },
              ...STATUS_CHIPS.filter(([status]) => counts.statuses[status] || filter.status === status).map(([status, name]) => ({
                value: status,
                label: name,
                status,
                count: counts.statuses[status] ?? 0,
              })),
            ]}
            value={filter.status ?? (filter.problems ? "problems" : "all")}
            onChange={(value) =>
              onFilter({ ...filter, problems: value === "problems", status: value === "all" || value === "problems" ? undefined : (value as Status) })
            }
          />
        )}
        {facet && values.length > 0 && (
          <FilterChips
            label={facet}
            options={[{ value: "*", label: "All", count: all }, ...values.map((value) => ({ value, label: value, count: counts.values[value] ?? 0 }))]}
            value={filter.column?.values[0] ?? "*"}
            onChange={(value) => onFilter({ ...filter, column: value === "*" ? undefined : { name: facet, values: [value] } })}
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
        {managers.length > 0 && (
          <FilterChips
            label="Managed by"
            options={[
              { value: "*", label: "All", count: all },
              ...managers.map((kind) => ({ value: kind, label: kind || "None", count: counts.managers[kind] ?? 0 })),
            ]}
            value={filter.managedBy ?? "*"}
            onChange={(value) => onFilter({ ...filter, managedBy: value === "*" ? undefined : value })}
          />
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
          {loading
            ? `Listing... ${(elapsed / 1000).toFixed(1)} s`
            : remaining > 0
              ? `Loading ${all.toLocaleString("en")} / ~${(all + remaining).toLocaleString("en")}`
              : narrowed
                ? `${count} of ${all} ${label}`
                : `${count} ${label}`}
        </span>
        {actions}
      </div>
      {remaining > 0 && (
        <p className="rlist-note">
          Sorting and status counts cover the {all.toLocaleString("en")} {label} loaded so far.
        </p>
      )}
      {arrived > 0 && (
        <div className="rlist-note" role="status">
          <span>
            <strong>
              {arrived} new {label.toLowerCase()}
            </strong>{" "}
            arrived while you were reading. The list stays put until you show them.
          </span>
          <Button size="sm" onClick={() => scroller.current!.scrollTo({ top: 0 })}>
            Show new {label.toLowerCase()}
          </Button>
        </div>
      )}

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
          onMenu={onMenu}
          loading={loading}
          error={rows.length > 0 ? undefined : error}
          // Rows not sent yet, such as those of a tab that was hidden until now.
          empty={total > 0 ? null : empty}
          sort={{ key: sort.column, descending: sort.descending }}
          onSort={(column) => onSort({ column, descending: column === sort.column && !sort.descending })}
          offset={offset}
          total={total}
        />
      </div>
    </section>
  );
}
