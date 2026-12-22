import { expect, test } from "vitest";
import { releaseRows, type Release } from "./helm";

const release = (name: string, namespace: string, status = "deployed", revision = "1"): Release => ({
  name,
  namespace,
  revision,
  status,
  updated: "2026-11-20 09:12:44.1 +0100 CET",
  chart: `${name}-1.0.0`,
  appVersion: "v2",
});
const RELEASES = [release("grafana", "monitoring", "deployed", "10"), release("argocd", "argocd", "deployed", "9"), release("traefik", "kube-system", "failed")];
const names = (...args: Parameters<typeof releaseRows>) => releaseRows(...args).rows.map(({ name }) => name);

test("the failing releases come first, then by namespace", () => {
  expect(names(RELEASES, undefined, {}, { column: "Status" })).toEqual(["traefik", "argocd", "grafana"]);
});

test("a revision sorts as a number", () => {
  expect(names(RELEASES, undefined, {}, { column: "Revision", descending: true })).toEqual(["grafana", "argocd", "traefik"]);
});

test("the filter takes words and the terms of the other lists", () => {
  const filter = (text: string) => names(RELEASES, undefined, { text }, { column: "Name" });
  expect(filter("KUBE-sys")).toEqual(["traefik"]);
  expect(filter("status:deployed ns:argo")).toEqual(["argocd"]);
  expect(filter("name:monitoring")).toEqual([]);
  expect(filter("  ")).toHaveLength(3);
});

test("the counts cover the namespace, not the filter", () => {
  const { rows, all, counts } = releaseRows(RELEASES, "kube-system", { text: "none" }, { column: "Name" });
  expect([rows.length, all, counts.problems, counts.statuses]).toEqual([0, 1, 1, { fail: 1 }]);
});
