import { useState } from "react";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { ClusterCard, type HomeCluster, type Reach } from "../../molecules/ClusterCard/ClusterCard";
import { homeSections } from "./sections";
import type { AllClusterSettings } from "../../../clusters";
import "./Home.css";

type Props = {
  clusters: HomeCluster[];
  settings: AllClusterSettings;
  favourites: string[];
  reach: Record<string, Reach>;
  /** The context being opened, if any. */
  opening?: string;
  adding: boolean;
  /** The current time in ms, so snapshot ages are stable in stories. */
  now: number;
  onOpen: (context: string) => void;
  onRetry: (context: string) => void;
  onToggleFavourite: (context: string) => void;
  onAdd: () => void;
};

export function Home({ clusters, settings, favourites, reach, opening, adding, now, onOpen, onRetry, onToggleFavourite, onAdd }: Props) {
  const [query, setQuery] = useState("");

  if (clusters.length === 0) {
    return (
      <section className="home-empty" aria-labelledby="home-empty-title">
        <h1 id="home-empty-title">No kubeconfig found</h1>
        <p>
          Binnacle looked in <code>$KUBECONFIG</code> and <code>~/.kube/config</code>. Choose a kubeconfig file to add its clusters.
          Binnacle reads kubeconfig files and does not change them.
        </p>
        <Button variant="primary" loading={adding} onClick={onAdd}>
          Choose a kubeconfig file
        </Button>
      </section>
    );
  }

  const sections = homeSections(clusters, settings, favourites, query);
  const reachable = Object.values(reach).filter(({ state }) => state === "reachable").length;
  return (
    <div className="home">
      <div className="home-bar">
        <Input
          type="search"
          className="home-search"
          aria-label="Search clusters"
          placeholder="Search clusters by name, folder, server or file"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="faint">
          {clusters.length} clusters &middot; {reachable} reachable
        </span>
        <Button size="sm" loading={adding} onClick={onAdd}>
          Add from kubeconfig
        </Button>
      </div>
      {sections.map(({ title, clusters }) => (
        <section key={title} className="home-sec">
          <h2>{title}</h2>
          <ul aria-label={title} className="home-grid">
            {clusters.map((cluster) => (
              <ClusterCard
                key={cluster.context}
                cluster={cluster}
                settings={settings[cluster.context]}
                reach={reach[cluster.context]}
                favourite={favourites.includes(cluster.context)}
                opening={opening === cluster.context}
                now={now}
                onOpen={() => onOpen(cluster.context)}
                onRetry={() => onRetry(cluster.context)}
                onToggleFavourite={() => onToggleFavourite(cluster.context)}
              />
            ))}
          </ul>
        </section>
      ))}
      {sections.length === 0 && <p className="faint">No cluster matches &ldquo;{query.trim()}&rdquo;.</p>}
      <p className="faint home-note">
        Snapshots stay on this computer, in the app config directory. They hold counts and versions only, never object data or
        secrets. The probe asks for the version and node readiness only.
      </p>
    </div>
  );
}
