import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "./components/atoms/Button/Button";
import { ClusterSidebar } from "./ClusterSidebar";
import { ThemePicker } from "./components/molecules/ThemePicker/ThemePicker";
import { applyTheme, followSystem, storedTheme, THEMES } from "./theme/theme";
import { Workspace, type SavedLayouts, type View } from "./components/organisms/Workspace/Workspace";
import { KeyboardMap } from "./components/organisms/KeyboardMap/KeyboardMap";
import { StatusBar } from "./components/organisms/StatusBar/StatusBar";
import { ANYWHERE, editable, KEYMAP, PALETTE_HINTS, REGION_HINTS } from "./keyboard/keys";
import { useFocusRegions } from "./keyboard/useFocusRegions";
import { Palette, type Command, type Resource } from "./Palette";
import "./App.css";

export type ClusterEntry = { context: string; server: string | null };
// A `login` error comes from the exec credential plugin; connecting again runs the plugin again.
export type ConnectError = { kind: "login" | "failed"; message: string };
export type Connection = { connecting?: boolean; version?: string; error?: ConnectError };

type Props = {
  clusters: ClusterEntry[];
  connections: Record<string, Connection>;
  onConnect: (context: string) => void;
};

export function ClusterList({ clusters, connections, onConnect }: Props) {
  return (
    <ul aria-label="Clusters" className="cluster-list">
      {clusters.map(({ context, server }) => {
        const { connecting, version, error } = connections[context] ?? {};
        return (
          <li key={context}>
            <span className="cluster-name">{context}</span>
            {server && <span className="cluster-server">{server}</span>}
            {version && <span className="cluster-version">{version}</span>}
            {error && <span role="alert">{error.message}</span>}
            <Button size="sm" loading={connecting} onClick={() => onConnect(context)}>
              {error?.kind === "login" ? "Log in again" : "Connect"}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

let saving = Promise.resolve();
// One save at a time, so an older layout never lands after a newer one.
function saveLayouts(layouts: SavedLayouts) {
  saving = saving.then(() => invoke<void>("save_layouts", { layouts })).catch((reason) => console.error(reason));
}

export default function App() {
  const [clusters, setClusters] = useState<ClusterEntry[]>([]);
  const [connections, setConnections] = useState<Record<string, Connection>>({});
  const [error, setError] = useState<string>();
  const [connected, setConnected] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [theme, setTheme] = useState(storedTheme);
  const [layouts, setLayouts] = useState<SavedLayouts>();
  const [keys, setKeys] = useState(false);
  const [palette, setPalette] = useState(false);
  // The resources opened from the palette, each a workspace view, and the one to show.
  const [opened, setOpened] = useState<Record<string, View>>({});
  const [show, setShow] = useState<{ view: string }>();
  const region = useFocusRegions();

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
    invoke<ClusterEntry[]>("list_clusters").then(setClusters, (reason) => setError(String(reason)));
    // shortcut: unreadable layouts start over and the next save replaces the file; keep a copy if users lose layouts.
    invoke<SavedLayouts | null>("load_layouts").then(
      (saved) => setLayouts(saved ?? {}),
      (reason) => {
        setError(`Saved layouts unreadable: ${reason}`);
        setLayouts({});
      },
    );
  }, []);

  const connect = (context: string) => {
    const update = (connection: Connection) => setConnections((all) => ({ ...all, [context]: connection }));
    update({ connecting: true });
    invoke<string>("connect_cluster", { context }).then(
      (version) => {
        update({ version });
        setConnected(context);
      },
      (error: ConnectError) => update({ error }),
    );
  };

  const chooseTheme = (choice: typeof theme) => {
    setTheme(choice);
    applyTheme(choice);
    invoke("save_theme", { theme: choice });
  };

  const contexts = clusters.flatMap(({ context }) => (connections[context]?.version ? [context] : []));
  const commands: Command[] = [
    ...clusters.flatMap(({ context }) =>
      contexts.includes(context) ? [] : [{ id: `connect:${context}`, label: `Connect to ${context}`, run: () => connect(context) }],
    ),
    { id: "settings", label: settings ? "Close settings" : "Open settings", run: () => setSettings(!settings) },
    { id: "keys", label: "Show all keys", keys: ["?"], run: () => setKeys(true) },
    ...THEMES.map(({ id, label }) => ({ id: `theme:${id}`, label: `Choose theme: ${label}`, run: () => chooseTheme(id) })),
  ];

  // shortcut: a placeholder stands in for the detail view (#19), and resource tabs restored from a saved layout stay
  // empty after a restart; render the detail from the view id when #19 lands.
  const openResource = (resource: Resource) => {
    const view = `resource:${resource.context}/${resource.group}/${resource.kind}/${resource.namespace}/${resource.name}`;
    const where = resource.namespace ? ` in ${resource.namespace}` : "";
    const content = (
      <p className="lead">
        {resource.kind} <b>{resource.name}</b>
        {where} on {resource.context}.
      </p>
    );
    setOpened((all) => ({ ...all, [view]: { title: `${resource.kind} ${resource.name}`, content } }));
    setSettings(false);
    setKeys(false);
    setShow({ view });
  };

  // shortcut: a plain toggle stands in for the settings view until the workspace can open it as a tab.
  return (
    <div className="app">
      <div className="app-body">
        {connected && <ClusterSidebar key={connected} context={connected} />}
        <main>
          <Button size="sm" className="settings-toggle" onClick={() => setSettings(!settings)}>
            {settings ? "Close settings" : "Settings"}
          </Button>
          {settings ? (
            <>
              <h1>Appearance</h1>
              <p className="lead">Changes apply right away and are saved on this computer.</p>
              <ThemePicker value={theme} onChange={chooseTheme} />
            </>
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
                    saveLayouts(saved);
                  }}
                  views={{
                    clusters: {
                      title: "Clusters",
                      content: <ClusterList clusters={clusters} connections={connections} onConnect={connect} />,
                    },
                    ...opened,
                  }}
                  show={show}
                />
              )}
            </>
          )}
        </main>
      </div>
      <Palette open={palette} onClose={() => setPalette(false)} contexts={contexts} commands={commands} onOpen={openResource} />
      <StatusBar hints={palette ? PALETTE_HINTS : keys ? [{ keys: ["?"], label: "Close" }] : [...((region && REGION_HINTS[region]) ?? []), ...ANYWHERE]} />
    </div>
  );
}
