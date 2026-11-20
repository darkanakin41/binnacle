import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "./components/atoms/Button/Button";
import { ClusterSidebar } from "./ClusterSidebar";
import { ThemePicker } from "./components/molecules/ThemePicker/ThemePicker";
import { applyTheme, followSystem, storedTheme } from "./theme/theme";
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

export default function App() {
  const [clusters, setClusters] = useState<ClusterEntry[]>([]);
  const [connections, setConnections] = useState<Record<string, Connection>>({});
  const [error, setError] = useState<string>();
  const [connected, setConnected] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [theme, setTheme] = useState(storedTheme);

  useEffect(() => followSystem(theme), [theme]);

  useEffect(() => {
    invoke<ClusterEntry[]>("list_clusters").then(setClusters, (reason) => setError(String(reason)));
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

  // shortcut: a plain toggle stands in for the settings view until the workspace can open it as a tab.
  return (
    <div className="app">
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
        ) : (
          <>
            <h1>Clusters</h1>
            {error && <p role="alert">{error}</p>}
            <ClusterList clusters={clusters} connections={connections} onConnect={connect} />
          </>
        )}
      </main>
    </div>
  );
}
