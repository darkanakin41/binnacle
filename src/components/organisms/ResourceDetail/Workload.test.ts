import { expect, test } from "vitest";
import { replicas, rolledOut, rollout, type Workload } from "./Workload";

const deployment = (status: Workload["status"], generation = 2, spec: Workload["spec"] = { replicas: 3 }): Workload => ({ kind: "Deployment", metadata: { generation }, spec, status });

test("counts the replicas of each workload kind", () => {
  expect(replicas({ kind: "DaemonSet", metadata: {}, spec: {}, status: { desiredNumberScheduled: 3, numberReady: 2, updatedNumberScheduled: 3, numberAvailable: 2 } })).toEqual([
    ["Desired", 3],
    ["Ready", 2],
    ["Updated", 3],
    ["Available", 2],
  ]);
  expect(replicas({ kind: "ReplicaSet", metadata: {}, spec: {}, status: { readyReplicas: 1 } })).toEqual([
    ["Desired", 1],
    ["Ready", 1],
    ["Available", 0],
  ]);
});

test("reads how a rollout goes", () => {
  const done = { observedGeneration: 2, replicas: 3, readyReplicas: 3, updatedReplicas: 3, availableReplicas: 3 };
  expect(rollout(deployment(done))).toEqual({ status: "ok", label: "Complete" });
  expect(rollout(deployment({ ...done, observedGeneration: 1 }))).toMatchObject({ status: "pend", label: "In progress" });
  expect(rollout(deployment({ ...done, updatedReplicas: 1 }))).toEqual({ status: "pend", label: "In progress", text: "1 of 3 updated." });
  expect(rollout(deployment({ ...done, availableReplicas: 2 }))).toEqual({ status: "pend", label: "In progress", text: "2 of 3 available." });
  expect(rollout(deployment({ ...done, replicas: 4 }))).toEqual({ status: "pend", label: "In progress", text: "1 old pod to remove." });
  expect(rollout(deployment(done, 2, { replicas: 3, paused: true }))).toEqual({ status: "pend", label: "Paused" });
  const stuck = { ...done, updatedReplicas: 1, conditions: [{ type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded", message: "timed out" }] };
  expect(rollout(deployment(stuck))).toEqual({ status: "fail", label: "Stuck", text: "timed out" });
});

test("counts the pods of a rollout that run the new revision", () => {
  const status = { replicas: 4, updatedReplicas: 1, availableReplicas: 3 };
  expect(rolledOut(deployment(status))).toEqual({ value: 0, max: 3 });
  expect(rolledOut(deployment({ ...status, availableReplicas: 4 }))).toEqual({ value: 1, max: 3 });
  expect(rolledOut(deployment({ replicas: 3, updatedReplicas: 3, availableReplicas: 3 }))).toEqual({ value: 3, max: 3 });
  expect(rolledOut({ kind: "DaemonSet", metadata: {}, spec: {}, status: { desiredNumberScheduled: 3, updatedNumberScheduled: 2, numberAvailable: 2 } })).toEqual({ value: 1, max: 3 });
});
