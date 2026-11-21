import type { HomeCluster } from "../../molecules/ClusterCard/ClusterCard";
import { displayName, type AllClusterSettings } from "../../../clusters";

export type Section = { title: string; clusters: HomeCluster[] };

/** The kubeconfig kubectl reads, as opposed to a file added on Home. */
export const DEFAULT_SOURCE = "Kubeconfig";

/**
 * The clusters that match `query`: pinned ones first, then one section per folder (the Settings > Clusters group, else
 * the kubeconfig file), each recently used first and the never connected ones after in kubeconfig order.
 */
export function homeSections(clusters: HomeCluster[], settings: AllClusterSettings, favourites: string[], query: string): Section[] {
  const needle = query.trim().toLowerCase();
  const matching = clusters
    .filter(({ context, server, source }) =>
      [context, displayName(context, settings[context]), settings[context]?.group, server, source].some((text) => text?.toLowerCase().includes(needle)),
    )
    .sort((a, b) => (b.snapshot?.lastConnected ?? 0) - (a.snapshot?.lastConnected ?? 0));
  const sections = new Map<string, HomeCluster[]>();
  for (const cluster of matching) {
    const title = favourites.includes(cluster.context) ? "Pinned" : (settings[cluster.context]?.group || cluster.source || DEFAULT_SOURCE);
    sections.set(title, [...(sections.get(title) ?? []), cluster]);
  }
  return [...sections].map(([title, clusters]) => ({ title, clusters })).sort((a, b) => Number(b.title === "Pinned") - Number(a.title === "Pinned"));
}
