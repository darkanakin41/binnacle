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

test("each concern offers the tabs of its object that say what to do next", () => {
  const base: Concern = { status: "fail", title: "", group: "", kind: "Pod", namespace: "apps", name: "web", cause: "", next: "", fromMetrics: false };
  const views = (extra: Partial<Concern>) => concernActions({ ...base, ...extra }).map(({ label, view }) => `${label}:${view}`);
  expect(views({ title: "Pod CrashLoopBackOff" })).toEqual(["Logs:logs", "Events:events"]);
  expect(views({ title: "Pod Pending" })).toEqual(["Events:events", "Open:overview"]);
  expect(views({ title: "CPU-throttled", fromMetrics: true })).toEqual(["Metrics:metrics", "Edit limits:yaml"]);
  expect(views({ title: "Node NotReady", kind: "Node", namespace: "" })).toEqual(["Open:overview", "Pods:pods"]);
  expect(views({ title: "Certificate False", group: "cert-manager.io", kind: "Certificate" })).toEqual(["Events:events", "Open:overview"]);
});
