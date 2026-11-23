import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { Button } from "./components/atoms/Button/Button";
import { ClusterSidebar } from "./ClusterSidebar";
import { SettingsView } from "./Settings";
import { displayName, environmentOf, readOnlyWhileDown, type AllClusterSettings, type ClusterSettings, type SavedForward } from "./clusters";
import type { Outage } from "./table";
import { useHome } from "./useHome";
import { KindList } from "./KindList";
import { applyTheme, followSystem, storedTheme, THEMES } from "./theme/theme";
import { Workspace, type SavedLayouts } from "./components/organisms/Workspace/Workspace";
import { KeyboardMap } from "./components/organisms/KeyboardMap/KeyboardMap";
import { StatusBar } from "./components/organisms/StatusBar/StatusBar";
import { ClusterTabs } from "./components/organisms/ClusterTabs/ClusterTabs";
import { ANYWHERE, editable, KEYMAP, PALETTE_HINTS, REGION_HINTS } from "./keyboard/keys";
import { useFocusRegions } from "./keyboard/useFocusRegions";
import { Palette, type Command, type Resource } from "./Palette";
import { ResourceView, resourceView, viewResource } from "./ResourceView";
import { PodLogs, logsView, viewLogs, type LogTarget } from "./PodLogs";
import { PodShell, shellView, viewShell, type ShellTarget } from "./PodShell";
import { FORWARDS_VIEW, PortForwards, sameForward } from "./PortForwards";
import { Overview } from "./OverviewView";
import { HELM_VIEW, HelmView } from "./HelmView";
import "./App.css";

export type ClusterEntry = { context: string; server: string | null; auth?: string | null };
// A `login` error comes from the exec credential plugin; connecting again runs the plugin again.
export type ConnectError = { kind: "login" | "failed" | "conflict"; message: string };
export type Connection = { connecting?: boolean; version?: string; error?: ConnectError };

let saving = Promise.resolve();
// One save at a time, so an older file never lands after a newer one.
function save(command: string, args: Record<string, unknown>) {
  saving = saving.then(() => invoke<void>(command, args)).catch((reason) => console.error(reason));
}

export default function App() {
  const [error, setError] = useState<string>();
  const [connected, setConnected] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [theme, setTheme] = useState(storedTheme);
  const [layouts, setLayouts] = useState<SavedLayouts>();
  // Undefined until loaded, and after a failed load, so a save never replaces a file the app could not read.
  const [clusterSettings, setClusterSettings] = useState<AllClusterSettings>();
  const home = useHome(setConnected, clusterSettings ?? {});
  const [keys, setKeys] = useState(false);
  const [palette, setPalette] = useState(false);
  const [show, setShow] = useState<{ view: string; title?: string; beside?: boolean }>();
  const region = useFocusRegions();
  // The contexts whose list watch is down, which makes them read-only.
  // shortcut: only an open kind list detects an outage, and the last list to report wins; track it per context in Rust if an object view alone must turn read-only.
  const [outages, setOutages] = useState<Record<string, Outage | undefined>>({});
  const reportOutage = useCallback((context: string, outage?: Outage) => setOutages((all) => ({ ...all, [context]: outage })), []);

  useEffect(() => followSystem(theme), [theme]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      } else if (event.key === "?" && !editable(event.target)) {
        event.preventDefault();
        setKeys((open) => !open);
      } else if (event.key === "Escape") {
        setKeys(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    invoke<AllClusterSettings | null>("load_cluster_settings").then(
      (saved) => setClusterSettings(saved ?? {}),
      (reason) => setError(`Cluster settings unreadable: ${reason}`),
    );
    // shortcut: unreadable layouts start over and the next save replaces the file; keep a copy if users lose layouts.
    invoke<SavedLayouts | null>("load_layouts").then(
      (saved) => setLayouts(saved ?? {}),
      (reason) => {
        setError(`Saved layouts unreadable: ${reason}`);
        setLayouts({});
      },
    );
  }, []);

  const changeCluster = (context: string, next: ClusterSettings) => {
    if (!clusterSettings) return;
    const all = { ...clusterSettings, [context]: next };
    setClusterSettings(all);
    save("save_cluster_settings", { settings: all });
  };

  const chooseTheme = (choice: typeof theme) => {
    setTheme(choice);
    applyTheme(choice);
    invoke("save_theme", { theme: choice });
  };

  const contexts = home.connected;
  const commands: Command[] = [
    ...home.clusters.flatMap(({ context }) =>
      contexts.includes(context) ? [] : [{ id: `connect:${context}`, label: `Connect to ${displayName(context, clusterSettings?.[context])}`, run: () => home.open(context) }],
    ),
    { id: "settings", label: settings ? "Close settings" : "Open settings", run: () => setSettings(!settings) },
    { id: "keys", label: "Show all keys", keys: ["?"], run: () => setKeys(true) },
    { id: "forwards", label: "Show port forwards", run: () => openForwards() },
    ...THEMES.map(({ id, label }) => ({ id: `theme:${id}`, label: `Choose theme: ${label}`, run: () => chooseTheme(id) })),
  ];

  // `beside` opens it next to the list it was selected in.
  const openResource = (resource: Resource, beside = false) => {
    setSettings(false);
    setKeys(false);
    setShow({ view: resourceView(resource), title: `${resource.kind} ${resource.name}`, beside });
  };

  // A tab next to the detail it opens from, which stays open.
  const openLogs = (target: LogTarget) => setShow({ view: logsView(target), title: `Logs: ${target.label}` });
  const openShell = (target: ShellTarget) => setShow({ view: shellView(target), title: `Shell: ${target.pod}` });
  const openForwards = () => {
    setSettings(false);
    setKeys(false);
    setShow({ view: FORWARDS_VIEW, title: "Port forwards" });
  };
  const forwardsOf = (context: string) => clusterSettings?.[context]?.forwards ?? [];
  const forwarded = (context: string, forward: SavedForward, restore: boolean) => {
    if (restore) changeCluster(context, { ...clusterSettings?.[context], forwards: [...forwardsOf(context), forward] });
    openForwards();
  };
  const stopped = (context: string, forward: SavedForward) => {
    const kept = forwardsOf(context).filter((saved) => !sameForward(saved, forward));
    if (kept.length < forwardsOf(context).length) changeCluster(context, { ...clusterSettings?.[context], forwards: kept });
  };

  // shortcut: a plain toggle stands in for the settings view until the workspace can open it as a tab.
  return (
    <div className={`app env-frame ${connected ? environmentOf(connected, clusterSettings?.[connected]) : "none"}`}>
      {contexts.length > 0 && <ClusterTabs contexts={contexts} settings={clusterSettings} current={connected} onSelect={setConnected} />}
      <div className="app-body">
        {connected && (
          <ClusterSidebar
            key={connected}
            context={connected}
            settings={clusterSettings?.[connected]}
            onOpen={(kind) => setShow({ view: `kind:${kind.id}`, title: kind.label })}
          />
        )}
        <main>
          <Button size="sm" className="settings-toggle" onClick={() => setSettings(!settings)}>
            {settings ? "Close settings" : "Settings"}
          </Button>
          {settings ? (
            <SettingsView
              theme={theme}
              onTheme={chooseTheme}
              clusters={home.clusters}
              settings={clusterSettings ?? {}}
              onChange={changeCluster}
              connections={home.connections}
              onConnect={home.open}
              layouts={layouts ?? {}}
            />
          ) : keys ? (
            <KeyboardMap groups={KEYMAP} onClose={() => setKeys(false)} />
          ) : (
            <>
              {error && <p role="alert">{error}</p>}
              {layouts && (
                <Workspace
                  // The layouts belong to the last cluster connected; "" before any.
                  cluster={connected ?? ""}
                  saved={layouts}
                  onSave={(saved) => {
                    // Kept here too, so the workspace comes back as it was after the settings.
                    setLayouts(saved);
                    save("save_layouts", { layouts: saved });
                  }}
                  views={{
                    clusters: {
                      title: "Home",
                      content: <div data-region="list">{home.home}</div>,
                    },
                  }}
                  show={show}
                  // A kind's list, `kind:<API group>/<Kind>`, needs the cluster the layout belongs to; an object names its own.
                  render={(view, title) => {
                    const resource = viewResource(view);
                    if (resource)
                      return (
                        <ResourceView
                          resource={resource}
                          settings={readOnlyWhileDown(clusterSettings?.[resource.context], !!outages[resource.context])}
                          onOpen={openResource}
                          onLogs={openLogs}
                          onShell={openShell}
                          onForwarded={forwarded}
                        />
                      );
                    if (view === FORWARDS_VIEW) return <PortForwards settings={clusterSettings ?? {}} onStopped={stopped} />;
                    const logs = viewLogs(view);
                    if (logs) return <PodLogs {...logs} settings={clusterSettings?.[logs.context]?.logs} />;
                    const shell = viewShell(view);
                    if (shell) return <PodShell {...shell} />;
                    if (connected && view === "kind:/Overview")
                      return <Overview key={connected} context={connected} settings={clusterSettings?.[connected]} onOpen={(resource) => openResource(resource, true)} />;
                    if (connected && view === HELM_VIEW) return <HelmView key={connected} context={connected} settings={clusterSettings?.[connected]} />;
                    return (
                      connected &&
                      view.startsWith("kind:") && (
                        <KindList
                          key={`${connected} ${view}`}
                          context={connected}
                          cluster={displayName(connected, clusterSettings?.[connected])}
                          kind={view.slice(5)}
                          label={title}
                          onOpen={(resource) => openResource(resource, true)}
                          onOutage={reportOutage}
                        />
                      )
                    );
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>
      <Palette open={palette} onClose={() => setPalette(false)} contexts={contexts} commands={commands} onOpen={openResource} />
      <StatusBar
        hints={
          palette
            ? PALETTE_HINTS
            : keys
              ? [{ keys: ["?"], label: "Close" }]
              : // The terminal takes the keys that work anywhere else.
                [...((region && REGION_HINTS[region]) ?? []), ...(region === "terminal" ? [] : ANYWHERE)]
        }
      />
    </div>
  );
}
