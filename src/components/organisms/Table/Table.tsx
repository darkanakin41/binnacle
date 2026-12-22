import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { shortcutOf } from "../../../keyboard/keys";
import "./Table.css";

export type Column<T> = {
  key: string;
  header: ReactNode;
  /** Fixed width in pixels; columns without one share the rest, at least NAME_MIN_WIDTH for a name and FLEXIBLE_MIN_WIDTH for another. */
  width?: number;
  numeric?: boolean;
  render: (row: T) => ReactNode;
  /** The cell is a resource name, shown in the mono font. */
  name?: boolean;
  /** The header sorts by this column when the table has `onSort`. */
  sortable?: boolean;
};

/** Below this, the table scrolls sideways rather than hide the column; a name needs more. */
const FLEXIBLE_MIN_WIDTH = 160;
const NAME_MIN_WIDTH = 240;

export type TableSort = { key: string; descending?: boolean };

type Props<T> = {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  selectedKey?: string;
  onSelect: (key: string) => void;
  /** Right-click, the Menu key or Shift F10 on a row: opens its menu at `at`, in viewport pixels. */
  onMenu?: (key: string, row: HTMLElement, at: { x: number; y: number }) => void;
  /** The row with the focus, as it moves. */
  onFocus?: (key: string) => void;
  /** The keys that act on the row of `key`, as `aria-keyshortcuts` names them, such as "l e", and what runs them. */
  shortcuts?: { key: string; keys: string };
  onShortcut?: (key: string, shortcut: string) => void;
  loading?: boolean;
  error?: ReactNode;
  empty: ReactNode;
  sort?: TableSort;
  onSort?: (key: string) => void;
  /** Makes a tree grid: whether a row that heads a group shows the rows of the group, undefined for the rows in a group. */
  expanded?: (row: T) => boolean | undefined;
  /**
   * A virtual table: `rows` are the rows from `offset` of `total`, and spacers of ROW_HEIGHT stand in for the others.
   * Its parent element scrolls it.
   */
  offset?: number;
  total?: number;
};

const SKELETON_ROWS = 5;
/** The height of a row; a virtual table sets `--row` to it, so the spacers match the rows. */
export const ROW_HEIGHT = 28;

// Arrow keys, j, k, g g and G move a row cursor and Enter or Space selects, as in the prototypes' keyboard model.
export function Table<T>({ label, columns, rows, rowKey, selectedKey, onSelect, onMenu, onFocus, shortcuts, onShortcut, loading, error, empty, sort, onSort, expanded, offset = 0, total }: Props<T>) {
  const body = useRef<HTMLTableSectionElement>(null);
  const [cursor, setCursor] = useState(0);
  // A row the keyboard moved to before its window arrived; it takes the focus once rendered.
  const pending = useRef<number>(undefined);
  // The first g of g g.
  const g = useRef(false);
  const count = total ?? rows.length;
  const focused = useRef<HTMLElement>(undefined);
  const rowAt = (index: number) => body.current?.querySelector<HTMLElement>(`tr[aria-rowindex="${index + 2}"]`);

  useEffect(() => {
    // The focused row left the table, such as on a delete: the row in its place takes the focus.
    if (focused.current?.isConnected === false && document.activeElement === document.body) rowAt(Math.min(cursor, count - 1))?.focus();
    if (pending.current === undefined) return;
    const row = rowAt(pending.current);
    if (row) {
      pending.current = undefined;
      row.focus();
    }
  });

  function onKeyDown(e: KeyboardEvent<HTMLTableRowElement>, at: number, key: string) {
    // A control in a cell, such as a button, keeps its own keys.
    if (e.target !== e.currentTarget) return;
    const letter = !e.ctrlKey && !e.altKey && !e.metaKey;
    const top = letter && e.key === "g" && g.current;
    g.current = letter && e.key === "g" && !top;
    const keys: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: count - 1 };
    if (letter) Object.assign(keys, { j: at + 1, k: at - 1, G: count - 1 });
    const next = top ? 0 : keys[e.key];
    if (next !== undefined) {
      e.preventDefault();
      const to = Math.max(0, Math.min(count - 1, next));
      setCursor(to);
      const row = rowAt(to);
      if (row) row.focus();
      else {
        pending.current = to;
        const scroller = body.current?.closest("table")?.parentElement;
        if (scroller) scroller.scrollTop = to * ROW_HEIGHT;
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(key);
    } else if (onMenu && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      const { left, bottom } = e.currentTarget.getBoundingClientRect();
      onMenu(key, e.currentTarget, { x: left + 24, y: bottom });
    } else if (onShortcut) {
      const shortcut = shortcutOf(e.nativeEvent);
      if (shortcut) onShortcut(key, shortcut);
    }
  }

  const spacer = (key: string, rowCount: number) =>
    rowCount > 0 && (
      <tr key={key} aria-hidden="true">
        <td colSpan={columns.length} style={{ height: rowCount * ROW_HEIGHT }} />
      </tr>
    );

  const message = (content: ReactNode, role?: "alert") => (
    <tr>
      <td colSpan={columns.length} className="msg">
        <div role={role}>{content}</div>
      </td>
    </tr>
  );

  return (
    <table
      className="grid"
      role={expanded ? "treegrid" : "grid"}
      aria-label={label}
      aria-busy={loading || undefined}
      aria-rowcount={total === undefined ? undefined : total + 1}
      style={{
        minWidth: columns.reduce((sum, c) => sum + (c.width ?? (c.name ? NAME_MIN_WIDTH : FLEXIBLE_MIN_WIDTH)), 0),
        ...(total === undefined ? undefined : ({ "--row": `${ROW_HEIGHT}px` } as CSSProperties)),
      }}
    >
      <colgroup>
        {columns.map((c) => (
          <col key={c.key} style={c.width ? { width: c.width } : undefined} />
        ))}
      </colgroup>
      <thead>
        <tr aria-rowindex={1}>
          {columns.map((c) => {
            const sorted = sort?.key === c.key;
            return (
              <th
                key={c.key}
                scope="col"
                className={c.numeric ? "num" : undefined}
                aria-sort={sorted ? (sort.descending ? "descending" : "ascending") : undefined}
              >
                {onSort && c.sortable ? (
                  // Out of the Tab order, so the list region starts on the rows; offer the keyboard another sort control.
                  <button type="button" className="sort" tabIndex={-1} onClick={() => onSort(c.key)}>
                    {c.header}
                    {sorted && <span aria-hidden="true">{sort.descending ? " \u2193" : " \u2191"}</span>}
                  </button>
                ) : (
                  c.header
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody ref={body}>
        {loading
          ? Array.from({ length: SKELETON_ROWS }, (_, r) => (
              <tr key={r} aria-hidden="true">
                {columns.map((c) => (
                  <td key={c.key} className={c.numeric ? "num" : undefined}>
                    <span className="skel" />
                  </td>
                ))}
              </tr>
            ))
          : error
            ? message(error, "alert")
            : rows.length === 0
              ? empty !== null && message(empty)
              : [
                  spacer("before", offset),
                  ...rows.map((row, i) => {
                    const key = rowKey(row);
                    const at = offset + i;
                    // The cursor row takes the Tab stop; the first rendered one when the cursor is out of the window.
                    const stop = cursor >= offset && cursor < offset + rows.length ? cursor : offset;
                    const open = expanded?.(row);
                    return (
                      <tr
                        key={key}
                        className={open === undefined ? undefined : "group"}
                        aria-expanded={open}
                        aria-level={expanded && (open === undefined ? 2 : 1)}
                        aria-rowindex={at + 2}
                        tabIndex={at === Math.min(stop, count - 1) ? 0 : -1}
                        aria-selected={key === selectedKey}
                        aria-keyshortcuts={(shortcuts?.key === key && shortcuts.keys) || undefined}
                        onFocus={(e) => {
                          focused.current = e.currentTarget;
                          setCursor(at);
                          onFocus?.(key);
                        }}
                        onClick={() => {
                          setCursor(at);
                          onSelect(key);
                        }}
                        onContextMenu={
                          onMenu &&
                          ((e) => {
                            e.preventDefault();
                            setCursor(at);
                            e.currentTarget.focus();
                            onMenu(key, e.currentTarget, { x: e.clientX, y: e.clientY });
                          })
                        }
                        onKeyDown={(e) => onKeyDown(e, at, key)}
                      >
                        {columns.map((c) => (
                          <td key={c.key} className={[c.numeric && "num", c.name && "name"].filter(Boolean).join(" ") || undefined}>
                            {c.render(row)}
                          </td>
                        ))}
                      </tr>
                    );
                  }),
                  spacer("after", count - offset - rows.length),
                ]}
      </tbody>
    </table>
  );
}
