import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import "./App.css";

export type ClusterEntry = { context: string; server: string | null };

export function ClusterList({ clusters }: { clusters: ClusterEntry[] }) {
  return (
    <ul aria-label="Clusters" className="cluster-list">
      {clusters.map(({ context, server }) => (
        <li key={context}>
          <span className="cluster-name">{context}</span>
          {server && <span className="cluster-server">{server}</span>}
        </li>
      ))}
    </ul>
  );
}

export default function App() {
  const [clusters, setClusters] = useState<ClusterEntry[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    invoke<ClusterEntry[]>("list_clusters").then(setClusters, (reason) => setError(String(reason)));
  }, []);

  return (
    <main>
      <h1>Clusters</h1>
      {error && <p role="alert">{error}</p>}
      <ClusterList clusters={clusters} />
    </main>
  );
}
