import { expect, test } from "vitest";
import { concernActions, throttled, type Concern } from "./overview";

test("only the pods throttled in a quarter of their CPU periods or more need attention", () => {
  const concerns = throttled({
    series: 3,
    rows: [
      { labels: { namespace: "apps", pod: "worker" }, value: "0.34" },
      { labels: { namespace: "apps", pod: "web" }, value: "0.05" },
      { labels: { namespace: "apps", pod: "idle" }, value: "NaN" },
    ],
  });
  expect(concerns.map(({ name, cause }) => [name, cause])).toEqual([["worker", "Throttled in 34% of its CPU periods over the last 5m."]]);
  expect(concerns[0]).toMatchObject({ kind: "Pod", namespace: "apps", status: "pend", fromMetrics: true });
});

test("the throttled pods of one workload are one entry, which opens the worst", () => {
  const row = (pod: string, value: string) => ({ labels: { namespace: "apps", pod }, value });
  const concerns = throttled({ series: 4, rows: [row("web-7d9f8c6b5-xk2sd", "0.3"), row("web-7d9f8c6b5-x5rj9", "0.5"), row("db-0", "0.4"), row("my-service", "0.4")] });
  expect(concerns.map(({ title, name, scope }) => [title, name, scope])).toEqual([
    ["web is CPU-throttled", "web-7d9f8c6b5-x5rj9", "2 pods"],
    ["db is CPU-throttled", "db-0", ""],
    ["my-service is CPU-throttled", "my-service", ""],
  ]);
});

test("each concern offers the tabs of its object or its pod that say what to do next", () => {
  const base: Concern = { status: "fail", title: "", group: "apps", kind: "Deployment", namespace: "apps", name: "web", cause: "", scope: "", next: "", reason: null, pod: "web-1", fromMetrics: false };
  const views = (extra: Partial<Concern>) => concernActions({ ...base, ...extra }).map(({ label, view, resource }) => `${label}:${view}:${resource.kind}/${resource.name}`);
  expect(views({ reason: "memory" })).toEqual(["Logs:logs:Pod/web-1", "Open:overview:Deployment/web"]);
  expect(views({ reason: "image" })).toEqual(["Events:events:Pod/web-1", "Open:overview:Deployment/web"]);
  expect(views({ fromMetrics: true })).toEqual(["Metrics:metrics:Pod/web-1", "Edit limits:yaml:Deployment/web"]);
  expect(views({ group: "", kind: "Node", name: "n1", pod: null })).toEqual(["Open:overview:Node/n1", "Pods:pods:Node/n1"]);
  expect(views({ group: "cert-manager.io", kind: "Certificate", pod: null })).toEqual(["Events:events:Certificate/web", "Open:overview:Certificate/web"]);
});
