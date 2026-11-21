import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Sidebar } from "./components/organisms/Sidebar/Sidebar";
import type { ServedKind } from "./components/organisms/Sidebar/kinds";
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
export function ClusterSidebar({ context, settings }: { context: string; settings?: ClusterSettings }) {
  const key = `binnacle.sidebar.${context}`;
  const [layout, setLayout] = useState(() => stored(key, settings?.open ?? DEFAULT_OPEN));
  const [kinds, setKinds] = useState<ServedKind[]>([]);
  const [current, setCurrent] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    invoke<ServedKind[]>("sidebar_kinds", { context }).then(setKinds, (error: ConnectError) => setError(error.message));
  }, [context]);
  useEffect(() => localStorage.setItem(key, JSON.stringify(layout)), [key, layout]);

  return (
    <>
      <Sidebar
        kinds={kinds}
        pinned={settings?.pinned ?? DEFAULT_PINNED}
        open={layout.open}
        onToggleGroup={(id) =>
          setLayout((all) => ({ ...all, open: all.open.includes(id) ? all.open.filter((other) => other !== id) : [...all.open, id] }))
        }
        rail={layout.rail}
        onToggleRail={() => setLayout((all) => ({ ...all, rail: !all.rail }))}
        currentId={current}
        onSelect={setCurrent}
      />
      {error && <p role="alert">{error}</p>}
    </>
  );
}
