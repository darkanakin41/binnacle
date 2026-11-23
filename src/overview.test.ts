import { expect, test } from "vitest";
import { throttled } from "./overview";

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
