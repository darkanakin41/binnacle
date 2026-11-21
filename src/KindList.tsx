import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
import { ResourceList } from "./components/organisms/ResourceList/ResourceList";
import { closeTable, entryKey, openTable, tableWindow, type Column, type Entry, type Filter, type Grouping, type Sort } from "./table";

type Shown = { total: number; offset: number; count: number; hidden: number; columns: Column[]; rows: Entry[] };

type Props = { context: string; kind: string; label: string; onOpen: (resource: Resource) => void };

/** The resource list of one kind, `<API group>/<Kind>` as the sidebar keys it, on its own table view in Rust. */
export function KindList({ context, kind: id, label, onOpen }: Props) {
  const slash = id.lastIndexOf("/");
  const [group, kind] = [id.slice(0, slash), id.slice(slash + 1)];
  const [view, setView] = useState<number>();
  const pods = group === "" && kind === "Pod";
  const [shown, setShown] = useState<Shown>({ total: 0, offset: 0, count: 0, hidden: 0, columns: [], rows: [] });
  const [error, setError] = useState<string>();
  const [labelError, setLabelError] = useState<string>();
  const [range, setRange] = useState({ offset: 0, limit: 0 });
  const events = id === "/Event";
  const [sort, setSort] = useState<Sort>({ column: events ? "Last Seen" : "Status" });
  const [filter, setFilter] = useState<Filter>(pods ? { hideCompleted: true } : {});
  const [grouping, setGrouping] = useState<Grouping>();
  const [selected, setSelected] = useState<string>();

  useEffect(() => {
    let closed = false;
    let opened: number | undefined;
    openTable(context, group, kind, (update) => {
      if ("error" in update) return setError(update.error.message);
      setError(undefined);
      // Updates leave out what did not change.
      setShown((before) => ({ ...before, ...update }));
    }).then(
      (id) => {
        if (closed) return closeTable(id);
        opened = id;
        setView(id);
      },
      (reason: ConnectError) => setError(reason.message),
    );
    return () => {
      closed = true;
      if (opened !== undefined) closeTable(opened);
    };
  }, [context, group, kind]);

  useEffect(() => {
    if (view === undefined || range.limit === 0) return;
    tableWindow(view, range.offset, range.limit, sort, filter, grouping).then(
      (window) => {
        setLabelError(undefined);
        setShown((before) => ({ ...before, ...window }));
      },
      (reason) => setLabelError(String(reason)),
    );
  }, [view, range, sort, filter, grouping]);

  return (
    <ResourceList
      label={label}
      {...shown}
      loading={shown.columns.length === 0 && !error}
      error={error}
      sort={sort}
      onSort={setSort}
      filter={filter}
      onFilter={setFilter}
      warningFilter={events}
      labelError={labelError}
      grouped={pods ? grouping !== undefined : undefined}
      onGrouped={pods ? (grouped) => setGrouping(grouped ? { expanded: [] } : undefined) : undefined}
      selectedKey={selected}
      onSelect={(key) => {
        const entry = shown.rows.find((entry) => entryKey(entry) === key);
        if (!entry) return;
        if ("group" in entry) {
          const { expanded } = grouping!;
          return setGrouping({ expanded: entry.group.expanded ? expanded.filter((other) => other !== key) : [...expanded, key] });
        }
        setSelected(key);
        // An event opens the object it is about.
        const about = entry.involved;
        if (about) {
          const group = about.apiVersion.includes("/") ? about.apiVersion.split("/")[0] : "";
          onOpen({ context, group, kind: about.kind, namespace: about.namespace, name: about.name });
        } else onOpen({ context, group, kind, namespace: entry.namespace, name: entry.name });
      }}
      onRange={(offset, limit) =>
        setRange((before) => (before.offset === offset && before.limit === limit ? before : { offset, limit }))
      }
    />
  );
}
