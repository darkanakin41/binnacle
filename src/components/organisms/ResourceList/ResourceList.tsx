import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { editable } from "../../../keyboard/keys";
import { usePicker } from "../../../keyboard/usePicker";
import { entryKey, type Counts, type Entry, type Column as ServerColumn, type Filter, type Sort } from "../../../table";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { ExternalLink } from "../../atoms/ExternalLink/ExternalLink";
import { Input } from "../../atoms/Input/Input";
import { Failure } from "../../molecules/Failure/Failure";
import { FilterChips } from "../../molecules/FilterChips/FilterChips";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { ROW_HEIGHT, Table, type Column } from "../Table/Table";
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
  /** The rows have no owner to show, so the list has no Managed by column. */
  unmanaged?: boolean;
  /** What the filter looks at, and its terms for the tooltip, when they are not those of the objects of a kind. */
  filterBy?: [string, string];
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
  /** Why the rows cannot be read; `asOf` says how old the ones on screen are. */
  error?: string;
  asOf?: string;
  onRetry?: () => void;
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
  /** Shows the chips of `facet` in the toolbar rather than in the View menu. */
  quickFacet?: boolean;
  /** The keys of the columns the user hid, and the change of them the View menu asks for. */
  hiddenColumns?: string[];
  onHiddenColumns?: (keys: string[]) => void;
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
  /** The rows picked for an action on several, by key, in the window or not; absent, the rows have no checkbox. */
  marked?: { keys: ReadonlySet<string>; onToggle: (key: string) => void };
  /** Below the rows, such as what to do with the marked ones. */
  footer?: ReactNode;
  /** Moves the focus to the row after the one of this key, such as when its object is deleted; a new object asks again. */
  focusAfter?: { key?: string };
  /** Opens the menu of the actions of a row. */
  onMenu?: (key: string, row: HTMLElement, at: { x: number; y: number }) => void;
  /** The focused row, the keys that act on it and what runs them, as the table takes them. */
  onFocus?: (key: string) => void;
  shortcuts?: { key: string; keys: string };
  onShortcut?: (key: string, shortcut: string) => void;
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
/** The columns every kind has, for the skeleton of a list that has not answered yet. */
const FIRST_COLUMNS: ServerColumn[] = [
  { name: "Name", type: "string", format: "name", priority: 0 },
  { name: "Age", type: "string", format: "", priority: 0 },
];
const FILTER_BY = ["name, label or node", "name:, ns:, node:, status: or label: before a value, app=web for a label, or any word"];
const NO_COUNTS: Counts = { statuses: {}, problems: 0, managers: {}, values: {} };

function ViewOption({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rlist-option">
      {title && <h3>{title}</h3>}
      {children}
    </div>
  );
}

/** A checkbox per row, for the pointer; the keyboard marks the focused row with a key, so it is no Tab stop. */
const markColumn = ({ keys, onToggle }: NonNullable<Props["marked"]>): Column<Entry> => ({
  key: "marked",
  header: <span className="sr">Selected</span>,
  width: 40,
  render: (entry) =>
    !("group" in entry) && (
      // A click beside the box must not open the row.
      <label className="rlist-mark" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          tabIndex={-1}
          aria-label={`Select ${entry.name}${entry.namespace && ` in ${entry.namespace}`}`}
          checked={keys.has(entry.key)}
          onChange={(e) => {
            onToggle(entry.key);
            // The row keeps the keys.
            e.currentTarget.closest("tr")?.focus();
          }}
        />
      </label>
    ),
});

/** A virtual list of the objects of one kind: Rust filters and sorts them, and sends the window it shows. */
export function ResourceList(props: Props) {
  const { label, columns, rows, offset, total, count, hidden = 0, loading, error, asOf, onRetry, notice, unmanaged, sort, onSort, filter, onFilter, facet, labelError } = props;
  const { grouped, onGrouped, hideToggle, selectedKey, onSelect, counts = NO_COUNTS, metrics, kind, cluster, namespace, all = 0, remaining = 0 } = props;
  const { onSearch, onClose, onMenu, actions, quickFacet, filterBy = FILTER_BY, hiddenColumns = [], onHiddenColumns, marked, footer } = props;
  const { chip, menu, place } = usePicker(undefined, true);
  const menuId = useId();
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
    let hidden = false;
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
      if (hidden && element.clientHeight > 0) element.scrollTo(left, top);
      hidden = element.clientHeight === 0;
      report();
    });
    resize.observe(element);
    return () => {
      element.removeEventListener("scroll", scrolled);
      resize.disconnect();
    };
  }, []);

  // Opening the list focuses the rows, which may still load; the cursor row takes the focus once it is there.
  const focusRow = () => scroller.current?.querySelector<HTMLElement>('tr[tabindex="0"]')?.focus();
  useEffect(() => {
    if (document.activeElement === scroller.current) focusRow();
  }, [rows]);

  const { focusAfter } = props;
  useEffect(() => {
    if (!focusAfter) return;
    const at = rows.findIndex((entry) => entryKey(entry) === focusAfter.key);
    const row = (index: number) => scroller.current?.querySelector<HTMLElement>(`tr[aria-rowindex="${index + 2}"]`);
    // Once the deleted row left, the cursor is on the one that took its place.
    if (at < 0) focusRow();
    else (row(offset + at + 1) ?? row(offset + at - 1))?.focus();
  }, [focusAfter]);

  const served = listColumns(
    loading && columns.length === 0 ? FIRST_COLUMNS : columns,
    rows.some((entry) => ("group" in entry ? entry.group.namespace : entry.namespace)),
    metrics,
  ).filter(({ key }) => !(unmanaged && key === "Managed by"));
  const optional = served.filter(({ key }) => key !== "Name" && key !== "Status");
  const shown = served.filter(({ key }) => !hiddenColumns.includes(key));
  const sortable = served.filter((column) => column.sortable);
  // Hiding the completed pods is the default view, not a filter the user set.
  const narrowed = !!(filter.text || filter.problems || filter.status || filter.column || filter.managedBy !== undefined);
  const filtered = narrowed || !!(filter.hideCompleted && hidden > 0);
  const clear = () => onFilter({ ...filter, text: undefined, problems: undefined, status: undefined, column: undefined, managedBy: undefined });
  // A chosen value stays offered after its last row goes.
  const offered = (counted: Record<string, number>, chosen?: string) => [...new Set([...Object.keys(counted), ...(chosen === undefined ? [] : [chosen])])];
  // None goes last.
  const managers = offered(counts.managers, filter.managedBy).sort((a, b) => Number(a === "") - Number(b === ""));
  const values = offered(counts.values, filter.column?.values[0]);
  const chosen = filter.status;
  const status = chosen ?? (filter.problems ? "problems" : "all");
  const rated = status !== "all" || counts.problems > 0 || columns.some((column) => column.name === "Status");
  const setStatus = (value: string) =>
    onFilter({ ...filter, problems: value === "problems", status: value === "all" || value === "problems" ? undefined : (value as Status) });
  const statusChip = (status: Status) => ({ value: status, label: STATUS_CHIPS.find(([other]) => other === status)?.[1] ?? status, status, count: counts.statuses[status] ?? 0 });
  const facetChips = facet && values.length > 0 && (
    <FilterChips
      label={facet}
      options={[{ value: "*", label: "All", count: all }, ...values.map((value) => ({ value, label: value, count: counts.values[value] ?? 0 }))]}
      value={filter.column?.values[0] ?? "*"}
      onChange={(value) => onFilter({ ...filter, column: value === "*" ? undefined : { name: facet, values: [value] } })}
    />
  );
  // The filters set in the menu, which nothing else in the toolbar would show.
  const menuFilters = Number(filter.managedBy !== undefined) + Number(!quickFacet && !!filter.column);
  const about = kind ? FIRST_USE[kind] : undefined;
  const empty = filtered ? (
    <div className="rlist-empty">
      <h3>No {label} match {filter.text || "the filters"}</h3>
      <p>
        The filter ran on {all} {label} in {namespace ?? "all namespaces"} of {cluster}.
      </p>
      <div className="rlist-empty-actions">
        <Button size="sm" onClick={clear}>
          Clear filter
        </Button>
        {onSearch && filter.text && (
          <Button size="sm" variant="ghost" onClick={() => onSearch(filter.text!)}>
            Search all clusters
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
          // The retry of a failure, while one shows.
          e.currentTarget.querySelector<HTMLButtonElement>('.failure button[aria-keyshortcuts="r"]')?.click();
        }
      }}
    >
      <div className="rlist-bar" data-region="list-toolbar">
        <Input
          type="search"
          className="rlist-text"
          aria-label={`Filter ${label}`}
          placeholder={`Filter by ${filterBy[0]}`}
          title={filterBy[1]}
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
        {rated && (
          <FilterChips
            label="Status"
            options={[chosen ? statusChip(chosen) : { value: "problems", label: "Problems", status: "fail", count: counts.problems }, { value: "all", label: "All", count: all }]}
            value={status}
            onChange={setStatus}
          />
        )}
        {quickFacet && facetChips}
        <span className="rlist-count" aria-live="polite">
          {loading
            ? `Listing... ${(elapsed / 1000).toFixed(1)} s`
            : remaining > 0
              ? `Loading ${all.toLocaleString("en")} / ~${(all + remaining).toLocaleString("en")}`
              : error && rows.length === 0
                ? ""
                : narrowed
                  ? `${count} of ${all} ${label}`
                  : `${count} ${label}`}
        </span>
        {actions}
        <button ref={chip} type="button" className="btn sm rlist-view" popoverTarget={menuId} onClick={place}>
          View
          {menuFilters > 0 && <span className="n">{menuFilters === 1 ? "1 filter" : `${menuFilters} filters`}</span>}
          <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div
          ref={menu}
          id={menuId}
          className="menu rlist-menu"
          popover="auto"
          role="dialog"
          aria-label={`View of ${label}`}
          // Esc closes the menu only, not the detail of the list too.
          onKeyDown={(e) => e.key === "Escape" && e.stopPropagation()}
        >
          {/* The headers sort with the mouse; this sorts with the keyboard and keeps the rows first in the list region. */}
          {sortable.length > 0 && (
            <ViewOption title="Sort by">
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
            </ViewOption>
          )}
          {onGrouped && (
            <ViewOption title="Group">
              <Segmented
                label="Group"
                options={[
                  { value: "flat", label: "Flat" },
                  { value: "owner", label: "By owner" },
                ]}
                value={grouped ? "owner" : "flat"}
                onChange={(value) => onGrouped(value === "owner")}
              />
            </ViewOption>
          )}
          {hideToggle && (
            <ViewOption>
              <label className="rlist-check">
                <input type="checkbox" checked={!!filter.hideCompleted} onChange={() => onFilter({ ...filter, hideCompleted: !filter.hideCompleted })} />
                {hideToggle}
                {filter.hideCompleted && <span className="rlist-hidden">{hidden} hidden</span>}
              </label>
            </ViewOption>
          )}
          {rated && (
            <ViewOption title="Only the status">
              <FilterChips
                label="Only the status"
                options={[
                  { value: "all", label: "Any" },
                  { value: "problems", label: "Problems", status: "fail", count: counts.problems },
                  ...STATUS_CHIPS.filter(([status]) => counts.statuses[status] || filter.status === status).map(([status]) => statusChip(status)),
                ]}
                value={status}
                onChange={setStatus}
              />
            </ViewOption>
          )}
          {!quickFacet && facetChips && <ViewOption title={facet}>{facetChips}</ViewOption>}
          {managers.length > 0 && (
            <ViewOption title="Managed by">
              <FilterChips
                label="Managed by"
                options={[{ value: "*", label: "Any" }, ...managers.map((kind) => ({ value: kind, label: kind || "None", count: counts.managers[kind] ?? 0 }))]}
                value={filter.managedBy ?? "*"}
                onChange={(value) => onFilter({ ...filter, managedBy: value === "*" ? undefined : value })}
              />
            </ViewOption>
          )}
          {onHiddenColumns && optional.length > 0 && (
            <ViewOption title="Columns">
              <div className="rlist-columns" role="group" aria-label="Columns">
                {optional.map(({ key, header }) => (
                  <label key={key} className="rlist-check">
                    <input
                      type="checkbox"
                      checked={!hiddenColumns.includes(key)}
                      onChange={() => onHiddenColumns(hiddenColumns.includes(key) ? hiddenColumns.filter((other) => other !== key) : [...hiddenColumns, key])}
                    />
                    {header}
                  </label>
                ))}
              </div>
            </ViewOption>
          )}
        </div>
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
      {/* A failure after rows arrived keeps them on screen. */}
      {error && (
        <div className="rlist-failure">
          <Failure
            title={`Cannot list ${label}`}
            error={error}
            note={rows.length > 0 && asOf && `Showing the list from ${asOf}.`}
            onRetry={() => {
              // The button leaves with the failure; the rows take the keys.
              scroller.current!.focus();
              onRetry?.();
            }}
          />
        </div>
      )}
      <div ref={scroller} className="rlist-rows" data-region="list" tabIndex={-1} onFocus={(e) => e.target === e.currentTarget && focusRow()}>
        <Table
          label={label}
          columns={marked && shown.length > 0 ? [markColumn(marked), ...entryColumns(shown)] : entryColumns(shown)}
          rows={rows}
          rowKey={entryKey}
          expanded={grouped ? (entry) => ("group" in entry ? entry.group.expanded : undefined) : undefined}
          selectedKey={selectedKey}
          onSelect={onSelect}
          onMenu={onMenu}
          onFocus={props.onFocus}
          shortcuts={props.shortcuts}
          onShortcut={props.onShortcut}
          loading={loading}
          // Rows not sent yet, such as those of a tab that was hidden until now.
          empty={total > 0 || error ? null : empty}
          sort={{ key: sort.column, descending: sort.descending }}
          onSort={(column) => onSort({ column, descending: column === sort.column && !sort.descending })}
          offset={offset}
          total={total}
        />
      </div>
      {footer}
    </section>
  );
}
