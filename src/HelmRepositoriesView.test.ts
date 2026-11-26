import { expect, test } from "vitest";
import type { Release } from "./components/organisms/HelmReleases/HelmReleases";
import { chartName } from "./HelmView";
import { releaseVersion } from "./HelmRepositoriesView";

const release = (chart: string): Release => ({ name: "r", namespace: "n", revision: "1", updated: "", status: "deployed", chart, appVersion: "" });

test("a release runs the version after its chart name, and no other chart", () => {
  expect(releaseVersion(release("grafana-8.5.0-rc.1"), "grafana")).toBe("8.5.0-rc.1");
  expect(releaseVersion(release("grafana-agent-0.4.0"), "grafana")).toBeUndefined();
  expect(releaseVersion(release("loki-6.0.0"), "grafana")).toBeUndefined();
});

test("the chart name of a release ends before the first dash and digit", () => {
  expect(chartName("kube-prometheus-stack-65.1.0")).toBe("kube-prometheus-stack");
  expect(chartName("traefik-v30.1.0-beta")).toBe("traefik");
  expect(chartName("plain")).toBe("plain");
});
