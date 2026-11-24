import { expect, test } from "vitest";
import { argoStatus, hpaCause, hpaMetrics, uncappedReplicas } from "./KindSections";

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
    { name: "cpu", type: "Resource", current: "82%", target: "70%", currentUtilization: 82, targetUtilization: 70 },
    { name: "requests_per_second", type: "Pods", current: "1200m", target: "1k" },
    { name: "queue_depth", type: "External", current: "unknown", target: "30" },
  ]);
  expect(hpaMetrics(metrics.slice(0, 1), null)).toEqual([{ name: "cpu", type: "Resource", current: "unknown", target: "70%", targetUtilization: 70 }]);
});

test("reads an Argo CD health as the lists count it", () => {
  expect(["Healthy", "Suspended", "Progressing", "Degraded", "Missing", "Unknown", undefined].map(argoStatus)).toEqual(["ok", "ok", "pend", "fail", "fail", "unk", undefined]);
});

const cpu = (target: number) => ({ type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: target } } });
const hpa = (conditions: { type: string; status: string; reason?: string; message?: string }[], current = 82) => ({
  spec: { scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "web" }, minReplicas: 2, maxReplicas: 4, metrics: [cpu(70)] },
  status: { currentReplicas: 4, desiredReplicas: 4, currentMetrics: [{ type: "Resource", resource: { name: "cpu", current: { averageUtilization: current } } }], conditions },
});

test("an HPA at its maximum says how many replicas its metrics want", () => {
  const capped = hpa([
    { type: "AbleToScale", status: "True", reason: "ReadyForNewScale" },
    { type: "ScalingLimited", status: "True", reason: "TooManyReplicas", message: "the desired replica count is more than the maximum replica count" },
  ]);
  // ceil(4 * 82 / 70) = 5
  expect(uncappedReplicas(capped)).toBe(5);
  expect(hpaCause(capped)).toEqual({
    status: "limit",
    title: "Capped at 4 replicas, wants 5",
    text: "cpu is at 82% against a 70% target. The autoscaler would add pods, but the maximum is 4.",
  });
});

test("an HPA at its minimum, unable to scale, scaling a target at 0, or free reads its cause", () => {
  expect(hpaCause(hpa([{ type: "ScalingLimited", status: "True", reason: "TooFewReplicas" }], 10))?.title).toBe("Held at the minimum of 2 replicas");
  expect(hpaCause(hpa([{ type: "AbleToScale", status: "False", reason: "FailedGetScale", message: "the HPA controller was unable to get the target's current scale" }]))).toEqual({
    status: "fail",
    title: "Cannot scale, FailedGetScale",
    text: "The HPA controller was unable to get the target's current scale.",
  });
  expect(hpaCause(hpa([{ type: "ScalingActive", status: "False", reason: "ScalingDisabled", message: "scaling is disabled since the replica count of the target is zero" }]))).toEqual({
    status: "pend",
    title: "Scaling is off",
    text: "Scaling is disabled since the replica count of the target is zero.",
  });
  expect(hpaCause(hpa([{ type: "ScalingActive", status: "False", reason: "FailedGetResourceMetric" }]))?.status).toBe("fail");
  expect(hpaCause(hpa([{ type: "ScalingLimited", status: "False", reason: "DesiredWithinRange" }]))).toBeUndefined();
  expect(uncappedReplicas({ spec: { scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "web" }, maxReplicas: 4 } })).toBeUndefined();
});
