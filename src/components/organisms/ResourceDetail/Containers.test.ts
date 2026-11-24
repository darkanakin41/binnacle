import { expect, test } from "vitest";
import { containerState, failureCause, type Pod } from "./Containers";

const NOW = Date.parse("2026-11-24T10:00:00Z");

const pod = (status: NonNullable<Pod["status"]>, memory?: string): Pod => ({
  spec: { containers: [{ name: "app", image: "ghcr.io/x/app:1", resources: memory ? { limits: { memory } } : undefined }] },
  status,
});

test("reads a container's state as its pill shows it", () => {
  expect(containerState({ name: "a", ready: true, state: { running: {} } })).toEqual({ status: "ok", text: "Running" });
  expect(containerState({ name: "a", ready: false, state: { running: {} } })).toEqual({ status: "pend", text: "Running, not ready" });
  expect(containerState({ name: "a", state: { waiting: { reason: "CrashLoopBackOff" } } })).toEqual({ status: "fail", text: "Waiting CrashLoopBackOff" });
  expect(containerState({ name: "a", state: { waiting: { reason: "ContainerCreating" } } })).toEqual({ status: "pend", text: "Waiting ContainerCreating" });
  expect(containerState({ name: "a", state: { terminated: { reason: "Completed", exitCode: 0 } } })).toEqual({ status: "ok", text: "Terminated Completed" });
  expect(containerState(undefined)).toEqual({ status: "pend", text: "Waiting" });
});

test("names an OOMKill in a CrashLoopBackOff, its limit, restarts and next try", () => {
  const cause = failureCause(
    pod(
      {
        containerStatuses: [
          {
            name: "app",
            restartCount: 14,
            state: { waiting: { reason: "CrashLoopBackOff", message: "back-off 5m0s restarting failed container=app pod=x" } },
            lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: "2026-11-24T09:57:20Z" } },
          },
        ],
      },
      "1Gi",
    ),
    NOW,
  );
  expect(cause).toEqual({
    container: "app",
    title: "Killed for using too much memory (OOMKilled, exit 137)",
    text: "Container app has a 1Gi memory limit. It restarted 14 times; the next try is in 2m.",
    status: "fail",
    logs: { previous: true },
  });
});

test("names the exit code of a container that just stopped, its own logs being the crash", () => {
  const cause = failureCause(pod({ containerStatuses: [{ name: "app", restartCount: 1, state: { terminated: { reason: "Error", exitCode: 1 } } }] }), NOW);
  expect(cause).toMatchObject({ title: "Exited with code 1 (Error)", text: "Container app restarted 1 time.", logs: { previous: false } });
});

test("names an image it cannot pull, without logs", () => {
  const cause = failureCause(pod({ containerStatuses: [{ name: "app", state: { waiting: { reason: "ImagePullBackOff", message: "Back-off pulling image" } } }] }), NOW);
  expect(cause).toEqual({ container: "app", title: "Cannot pull the image (ImagePullBackOff)", text: "Container app uses ghcr.io/x/app:1. Back-off pulling image", status: "fail" });
});

test("finds the failing init container first, and none for a healthy or starting pod", () => {
  const failing: Pod = {
    spec: { initContainers: [{ name: "migrate" }], containers: [{ name: "app" }] },
    status: {
      initContainerStatuses: [{ name: "migrate", restartCount: 3, state: { waiting: { reason: "CrashLoopBackOff" } }, lastState: { terminated: { exitCode: 2 } } }],
      containerStatuses: [{ name: "app", state: { waiting: { reason: "PodInitializing" } } }],
    },
  };
  expect(failureCause(failing, NOW)).toMatchObject({ container: "migrate", title: "Exited with code 2 (Error)" });
  expect(failureCause(pod({ containerStatuses: [{ name: "app", ready: true, restartCount: 2, state: { running: {} }, lastState: { terminated: { exitCode: 1 } } }] }), NOW)).toBeUndefined();
  expect(failureCause(pod({ containerStatuses: [{ name: "app", state: { waiting: { reason: "ContainerCreating" } } }] }), NOW)).toBeUndefined();
});
