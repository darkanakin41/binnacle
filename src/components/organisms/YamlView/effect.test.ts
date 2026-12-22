import { expect, test } from "vitest";
import { effectOf } from "./effect";

const workload = (kind: string, spec: object, image = "web:1") => ({ apiVersion: "apps/v1", kind, spec: { replicas: 2, template: { spec: { containers: [{ image }] } }, ...spec }, status: { desiredNumberScheduled: 3 } });
const text = (kind: string, before: object, after: object, image = "web:2") => effectOf(workload(kind, before), workload(kind, after, image)).text;

test("a new template replaces the pods, as the strategy of the workload says", () => {
  expect(effectOf(workload("Deployment", {}), workload("Deployment", {}, "web:2"))).toEqual({ status: "pend", text: "Replaces 2 pods, in a rolling update" });
  expect(text("Deployment", {}, { strategy: { type: "Recreate" } })).toBe("Stops 2 pods at once, then starts the new ones");
  expect(text("Deployment", {}, { paused: true })).toBe("Replaces no pod while the rollout is paused");
  expect(text("StatefulSet", {}, { updateStrategy: { rollingUpdate: { partition: 1 } } })).toBe("Replaces 1 pod, one at a time");
  expect(text("DaemonSet", {}, { updateStrategy: { type: "OnDelete" } })).toBe("Replaces a pod only once you delete it");
});

test("a new count scales, with or without a new template", () => {
  expect(text("Deployment", {}, { replicas: 3 }, "web:1")).toBe("Scales from 2 to 3 pods");
  expect(text("Deployment", {}, { replicas: 1 })).toBe("Scales from 2 to 1 pod. Replaces 1 pod, in a rolling update");
});

test("any other change leaves the pods alone", () => {
  expect(effectOf(workload("Deployment", {}), workload("Deployment", { minReadySeconds: 5 }))).toEqual({ status: "ok", text: "Restarts no pod" });
  expect(effectOf({ apiVersion: "v1", kind: "ConfigMap" }, null)).toEqual({ status: "ok", text: "Updates the ConfigMap" });
});
