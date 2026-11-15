import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import "./Table.css";

export type Column<T> = {
  key: string;
  header: ReactNode;
  /** Fixed width in pixels; columns without one share the rest. */
  width?: number;
  numeric?: boolean;
  render: (row: T) => ReactNode;
  /** The cell is a resource name, shown in the mono font. */
  name?: boolean;
};

type Props<T> = {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  selectedKey?: string;
  onSelect: (key: string) => void;
  loading?: boolean;
  error?: ReactNode;
  empty: ReactNode;
};

const SKELETON_ROWS = 5;

// Arrow keys move a row cursor and Enter or Space selects, as in the prototypes' keyboard model.
export function Table<T>({ label, columns, rows, rowKey, selectedKey, onSelect, loading, error, empty }: Props<T>) {
  const body = useRef<HTMLTableSectionElement>(null);
  const [cursor, setCursor] = useState(0);

  function onKeyDown(e: KeyboardEvent<HTMLTableRowElement>, i: number) {
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      const to = Math.max(0, Math.min(rows.length - 1, next));
      setCursor(to);
      body.current?.rows[to]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(rowKey(rows[i]));
    }
  }

  const message = (content: ReactNode, role?: "alert") => (
    <tr>
      <td colSpan={columns.length} className="msg">
        <div role={role}>{content}</div>
      </td>
    </tr>
  );

  return (
    <table className="grid" role="grid" aria-label={label} aria-busy={loading || undefined}>
      <colgroup>
        {columns.map((c) => (
          <col key={c.key} style={c.width ? { width: c.width } : undefined} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col" className={c.numeric ? "num" : undefined}>
              {c.header}
            </th>
          ))}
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
              ? message(empty)
              : rows.map((row, i) => {
                  const key = rowKey(row);
                  return (
                    <tr
                      key={key}
                      tabIndex={i === Math.min(cursor, rows.length - 1) ? 0 : -1}
                      aria-selected={key === selectedKey}
                      onClick={() => {
                        setCursor(i);
                        onSelect(key);
                      }}
                      onKeyDown={(e) => onKeyDown(e, i)}
                    >
                      {columns.map((c) => (
                        <td key={c.key} className={[c.numeric && "num", c.name && "name"].filter(Boolean).join(" ") || undefined}>
                          {c.render(row)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
      </tbody>
    </table>
  );
}
