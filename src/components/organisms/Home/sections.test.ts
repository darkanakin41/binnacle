import { expect, test } from "vitest";
import type { HomeCluster, Snapshot } from "../../molecules/ClusterCard/ClusterCard";
import { homeSections } from "./sections";

const cluster = (context: string, source: string | null, lastConnected?: number): HomeCluster => ({
  context,
  server: `https://${context}.example`,
  source,
  snapshot: lastConnected === undefined ? null : ({ lastConnected } as Snapshot),
});

const CLUSTERS = [
  cluster("lab", null, 1),
  cluster("never", null),
  cluster("lab-backup", null, 3),
  cluster("work-int", "/w.yaml"),
  cluster("work-prod", "/w.yaml", 2),
];

const titles = (sections: ReturnType<typeof homeSections>) =>
  sections.map(({ title, clusters }) => [title, clusters.map(({ context }) => context)]);

test("puts pinned clusters first, then groups by kubeconfig file, recently used first", () => {
  expect(titles(homeSections(CLUSTERS, {}, ["work-prod"], ""))).toEqual([
    ["Pinned", ["work-prod"]],
    ["Kubeconfig", ["lab-backup", "lab", "never"]],
    ["/w.yaml", ["work-int"]],
  ]);
});

test("puts a cluster in its Settings > Clusters folder and finds it by its name there", () => {
  const settings = { lab: { group: "Homelab", name: "Basement" } };
  expect(titles(homeSections(CLUSTERS, settings, [], ""))).toEqual([
    ["Kubeconfig", ["lab-backup", "never"]],
    ["/w.yaml", ["work-prod", "work-int"]],
    ["Homelab", ["lab"]],
  ]);
  expect(titles(homeSections(CLUSTERS, settings, [], "basement"))).toEqual([["Homelab", ["lab"]]]);
  expect(titles(homeSections(CLUSTERS, settings, [], "homelab"))).toEqual([["Homelab", ["lab"]]]);
});

test("matches the query against the context, server and file", () => {
  expect(titles(homeSections(CLUSTERS, {}, [], " LAB"))).toEqual([["Kubeconfig", ["lab-backup", "lab"]]]);
  expect(titles(homeSections(CLUSTERS, {}, [], "w.yaml"))).toEqual([["/w.yaml", ["work-prod", "work-int"]]]);
  expect(homeSections(CLUSTERS, {}, [], "nothing")).toEqual([]);
});
