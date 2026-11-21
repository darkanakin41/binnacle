import { expect, test } from "vitest";
import { related, summaryStatus, type KubeObject } from "./summary";

const object = (fields: Partial<KubeObject>): KubeObject => ({ apiVersion: "v1", kind: "Pod", metadata: { name: "x", namespace: "apps" }, ...fields });

test("reads the status of a pod, a deployment and a kind without one", () => {
  const crashing = object({
    status: { phase: "Running", containerStatuses: [{ name: "web", state: { waiting: { reason: "CrashLoopBackOff" } } }] },
  });
  expect(summaryStatus(crashing)).toEqual({ status: "fail", reason: "CrashLoopBackOff" });
  expect(summaryStatus(object({ status: { phase: "Running" } }))).toEqual({ status: "ok", reason: "Running" });
  expect(summaryStatus(object({ metadata: { name: "x", deletionTimestamp: "2026-11-21T00:00:00Z" } }))?.status).toBe("term");

  const unavailable = object({ status: { conditions: [{ type: "Available", status: "False", reason: "MinimumReplicasUnavailable" }] } });
  expect(summaryStatus(unavailable)).toEqual({ status: "fail", reason: "MinimumReplicasUnavailable" });
  expect(summaryStatus(object({ status: { conditions: [{ type: "Ready", status: "True" }] } }))).toEqual({ status: "ok", reason: "Ready" });
  expect(summaryStatus(object({}))).toBeUndefined();
});

test("links the owners in their API group, then the node of a pod", () => {
  const pod = object({
    metadata: { name: "x", namespace: "apps", ownerReferences: [{ apiVersion: "apps/v1", kind: "ReplicaSet", name: "web-6c8d9b7f4" }] },
    spec: { nodeName: "k3s-w-2" },
  });
  expect(related(pod)).toEqual([
    { group: "apps", kind: "ReplicaSet", namespace: "apps", name: "web-6c8d9b7f4" },
    { group: "", kind: "Node", namespace: "", name: "k3s-w-2" },
  ]);
});
