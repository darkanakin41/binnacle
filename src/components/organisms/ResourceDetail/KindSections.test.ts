import { expect, test } from "vitest";
import { argoStatus, hpaMetrics } from "./KindSections";

test("pairs each HPA metric with its current value by type and name", () => {
  const metrics = [
    { type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: 70 } } },
    { type: "Pods", pods: { metric: { name: "requests_per_second" }, target: { type: "AverageValue", averageValue: "1k" } } },
    { type: "External", external: { metric: { name: "queue_depth" }, target: { type: "Value", value: "30" } } },
  ];
  const current = [
    { type: "Pods", pods: { metric: { name: "requests_per_second" }, current: { averageValue: "1200m" } } },
    { type: "Resource", resource: { name: "cpu", current: { averageUtilization: 82, averageValue: "410m" } } },
  ];
  expect(hpaMetrics(metrics, current)).toEqual([
    { name: "cpu", type: "Resource", current: "82%", target: "70%" },
    { name: "requests_per_second", type: "Pods", current: "1200m", target: "1k" },
    { name: "queue_depth", type: "External", current: "unknown", target: "30" },
  ]);
  expect(hpaMetrics(metrics.slice(0, 1), null)).toEqual([{ name: "cpu", type: "Resource", current: "unknown", target: "70%" }]);
});

test("reads an Argo CD health as the lists count it", () => {
  expect(["Healthy", "Suspended", "Progressing", "Degraded", "Missing", "Unknown", undefined].map(argoStatus)).toEqual(["ok", "ok", "pend", "fail", "fail", "unk", undefined]);
});
