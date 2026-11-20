import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Sidebar } from "./components/organisms/Sidebar/Sidebar";
import type { ServedKind } from "./components/organisms/Sidebar/kinds";
import type { ConnectError } from "./App";

type Layout = { pinned: string[]; open: string[]; rail: boolean };

const DEFAULT: Layout = { pinned: ["/Pod", "apps/Deployment", "/Service"], open: ["pinned", "workloads"], rail: false };

// shortcut: kept in the webview's localStorage per context; move to the cluster settings file (PRD: pinned kinds and
// open sidebar groups are cluster defaults) when Settings > Clusters lands.
function stored(key: string): Layout {
  try {
    return { ...DEFAULT, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return DEFAULT;
  }
}

/** The sidebar of a connected cluster; mount it with `key={context}` so each cluster keeps its own layout. */
export function ClusterSidebar({ context }: { context: string }) {
  const key = `binnacle.sidebar.${context}`;
  const [layout, setLayout] = useState(() => stored(key));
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
        pinned={layout.pinned}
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
