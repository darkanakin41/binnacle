import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Sidebar } from "./components/organisms/Sidebar/Sidebar";
import { groupKinds, HELM_RELEASES, HELM_REPOSITORIES, OVERVIEW, type ServedKind, type SidebarKind } from "./components/organisms/Sidebar/kinds";
import type { ConnectError } from "./App";
import { DEFAULT_OPEN, DEFAULT_PINNED, type ClusterSettings } from "./clusters";
import { poll } from "./polling";
import type { Problems } from "./theme/status";

type Layout = { open: string[]; rail: boolean };

/** The badges of the snapshot in every namespace and when they were counted; null before the first connection. */
type Counted = { problems: Record<string, Problems> | null; at: number | null };

/** The badge of an open list, from its live rows in `namespace`, undefined for all. */
export type LiveBadge = { problems?: Problems; namespace?: string };

const RECOUNT_MS = 60_000;
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// The open groups and the rail are remembered in the webview's localStorage per context; Settings > Clusters only
// sets the groups open on a first visit.
function stored(key: string, open: string[]): Layout {
  const first = { open, rail: false };
  try {
    return { ...first, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return first;
  }
}

/** The sidebar of a connected cluster; mount it with `key={context}` so each cluster keeps its own layout. */
export function ClusterSidebar({
  context,
  settings,
  namespace,
  live = {},
  recount,
  current,
  onOpen,
}: {
  context: string;
  settings?: ClusterSettings;
  /** The namespace of the context bar, where the kinds the user may not list get locked; undefined for all. */
  namespace?: string;
  /** The badges of the open lists by kind id, which replace those of the snapshot. */
  live?: Record<string, LiveBadge>;
  /** Changes to count the problems again now, such as on the Overview Refresh. */
  recount: number;
  /** The id of the kind the workspace shows. */
  current?: string;
  onOpen: (kind: SidebarKind) => void;
}) {
  const key = `binnacle.sidebar.${context}`;
  const [layout, setLayout] = useState(() => stored(key, settings?.open ?? DEFAULT_OPEN));
  const [kinds, setKinds] = useState<ServedKind[]>([]);
  const [error, setError] = useState<string>();
  const [counted, setCounted] = useState<Counted>();

  useEffect(() => {
    invoke<ServedKind[]>("sidebar_kinds", { context, namespace }).then((served) => setKinds([OVERVIEW, HELM_RELEASES, HELM_REPOSITORIES, ...served]), (error: ConnectError) => setError(error.message));
  }, [context, namespace]);
  useEffect(() => localStorage.setItem(key, JSON.stringify(layout)), [key, layout]);
  // The snapshot's badges first, then counted again every minute while the sidebar shows the cluster. A failed count
  // keeps the last badges, whose tooltip says how old they are.
  useEffect(() => {
    let current = true;
    const read = (again: boolean) => invoke<Counted>("sidebar_problems", { context, recount: again }).then((read) => current && setCounted(read), () => {});
    const stop = poll((first) => read(!first || recount > 0), RECOUNT_MS);
    return () => {
      current = false;
      stop();
    };
  }, [context, recount]);

  const badges = Object.fromEntries(
    groupKinds(kinds).all.flatMap((kind) => {
      const shown = live[kind.id];
      const problems = shown ? shown.problems : counted?.problems?.[kind.id];
      if (!problems) return [];
      const where = kind.namespace == null ? "in the cluster" : shown?.namespace ? `in ${shown.namespace}` : "in all namespaces";
      const when = shown ? "live" : `as of ${time(counted!.at!)}`;
      const what = problems.status === "limit" ? "at their limit" : "with problems";
      return [[kind.id, { ...problems, title: `${kind.label}: ${problems.count} ${what} ${where}, ${when}` }]];
    }),
  );

  return (
    <>
      <Sidebar
        kinds={kinds}
        problems={badges}
        pinned={settings?.pinned ?? DEFAULT_PINNED}
        open={layout.open}
        onToggleGroup={(id) =>
          setLayout((all) => ({ ...all, open: all.open.includes(id) ? all.open.filter((other) => other !== id) : [...all.open, id] }))
        }
        rail={layout.rail}
        onToggleRail={() => setLayout((all) => ({ ...all, rail: !all.rail }))}
        currentId={current}
        onSelect={(id) => {
          const kind = groupKinds(kinds).all.find((kind) => kind.id === id);
          if (kind) onOpen(kind);
        }}
      />
      {error && <p role="alert">{error}</p>}
    </>
  );
}
