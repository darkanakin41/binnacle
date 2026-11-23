import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Sidebar } from "./components/organisms/Sidebar/Sidebar";
import { groupKinds, HELM_RELEASES, kindId, OVERVIEW, type ServedKind, type SidebarKind } from "./components/organisms/Sidebar/kinds";
import type { ConnectError } from "./App";
import { DEFAULT_OPEN, DEFAULT_PINNED, type ClusterSettings } from "./clusters";

type Layout = { open: string[]; rail: boolean };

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
  onOpen,
}: {
  context: string;
  settings?: ClusterSettings;
  /** The namespace of the context bar, where the kinds the user may not list get locked; undefined for all. */
  namespace?: string;
  onOpen: (kind: SidebarKind) => void;
}) {
  const key = `binnacle.sidebar.${context}`;
  const [layout, setLayout] = useState(() => stored(key, settings?.open ?? DEFAULT_OPEN));
  const [kinds, setKinds] = useState<ServedKind[]>([]);
  const [current, setCurrent] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    invoke<ServedKind[]>("sidebar_kinds", { context, namespace }).then((served) => setKinds([OVERVIEW, HELM_RELEASES, ...served]), (error: ConnectError) => setError(error.message));
  }, [context, namespace]);
  useEffect(() => localStorage.setItem(key, JSON.stringify(layout)), [key, layout]);

  return (
    <>
      <Sidebar
        kinds={kinds}
        problems={Object.fromEntries(kinds.flatMap((kind) => (kind.problems ? [[kindId(kind), kind.problems]] : [])))}
        pinned={settings?.pinned ?? DEFAULT_PINNED}
        open={layout.open}
        onToggleGroup={(id) =>
          setLayout((all) => ({ ...all, open: all.open.includes(id) ? all.open.filter((other) => other !== id) : [...all.open, id] }))
        }
        rail={layout.rail}
        onToggleRail={() => setLayout((all) => ({ ...all, rail: !all.rail }))}
        currentId={current}
        onSelect={(id) => {
          setCurrent(id);
          const kind = groupKinds(kinds).all.find((kind) => kind.id === id);
          if (kind) onOpen(kind);
        }}
      />
      {error && <p role="alert">{error}</p>}
    </>
  );
}
