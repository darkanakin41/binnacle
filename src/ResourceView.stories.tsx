import { EditorView } from "@codemirror/view";
import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { ObjectChange } from "./liveObject";
import { PaneContext } from "./components/organisms/Workspace/pane";
import { ResourceView } from "./ResourceView";

// Sample data: a Deployment with two pods, deployed by Argo CD, on a mocked cluster.
const DEPLOYMENT = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid: "web", resourceVersion: "1", creationTimestamp: "2026-11-01T00:00:00Z", generation: 1 },
  spec: { replicas: 2, selector: { matchLabels: { app: "web" } }, template: { spec: { containers: [{ name: "web", image: "nginx:1" }] } } },
  status: { observedGeneration: 1, replicas: 2, readyReplicas: 2, updatedReplicas: 2, availableReplicas: 2 },
};
const child = (name: string) => ({ namespace: "shop", name, created: "2026-12-01T00:00:00Z", status: "Running", health: { status: "ok", problem: false } });
const DETAIL = {
  object: DEPLOYMENT,
  health: { status: "ok", problem: false },
  events: [],
  children: [child("web-a"), child("web-b")],
  nextRun: null,
  argoApplication: { namespace: "argocd", name: "shop", automated: true, selfHeal: true, source: null },
  upstream: [],
  certificate: null,
  routes: [],
  nodeCapacity: null,
  volumeUsage: null,
  provenance: { managedBy: null, deployedBy: { kind: "Argo CD", name: "shop", confidence: "med", source: "annotation argocd.argoproj.io/tracking-id" }, lastWrittenBy: null },
};
const template = (image: string, env?: object[]) => ({ spec: { containers: [{ name: "web", image, ...(env && { env }) }] } });
/** Three revisions, of which the Deployment came back to the oldest one. */
const REVISIONS = [
  { revision: 4, created: "2026-11-01T00:00:00Z", reused: true, current: true, template: template("nginx:1") },
  { revision: 3, created: "2026-11-20T00:00:00Z", reused: false, current: false, template: template("nginx:3", [{ name: "LOG", value: "debug" }]) },
  { revision: 2, created: "2026-11-10T00:00:00Z", reused: false, current: false, template: template("nginx:2") },
];
const CRONJOB = (suspend: boolean) => ({
  ...DETAIL,
  object: {
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: { name: "backup", namespace: "shop", uid: "backup", resourceVersion: suspend ? "2" : "1", creationTimestamp: "2026-11-01T00:00:00Z" },
    spec: { schedule: "0 3 * * *", suspend, jobTemplate: { spec: { template: { spec: { containers: [{ name: "dump" }] } } } } },
    status: {},
  },
  children: [],
});
/** As the API server returns the Job it created: with the selector it made. */
const JOB = {
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: { name: "backup-manual-1", namespace: "shop" },
  spec: { selector: { matchLabels: { "batch.kubernetes.io/controller-uid": "j" } }, template: { spec: { containers: [{ name: "dump" }] } } },
};
const node = (kind: string, name: string) => ({ group: "apps", kind, name });

/** The detail the mocked cluster returns, which a story changes as a controller would. */
let detail: unknown;
type Asked = { verb: string; kind: string };
/** The access reviews the mocked cluster denies. */
let denied: (asked: Asked) => boolean;
/** Tells the open detail of a change to its object, as its watch would. */
let tell: (change: ObjectChange) => void;
const cluster = fn((cmd: string, args?: unknown): unknown => {
  switch (cmd) {
    case "watch_resource": {
      const { changes } = args as { changes: Channel<ObjectChange> };
      tell = (change) => changes.onmessage(change);
      return 7;
    }
    case "unwatch_resource":
      return null;
    case "resource_detail":
      return detail;
    case "resource_relations":
      return [[node("Deployment", "web")], [node("ReplicaSet", "web-1"), node("ReplicaSet", "web-2")], [node("Pod", "web-a"), node("Pod", "web-b")]];
    case "deployment_revisions":
      return REVISIONS;
    case "can_i":
      return { allowed: !denied(args as Asked), reason: "", plural: (args as Asked).kind === "Job" ? "jobs" : "deployments" };
    case "probe_metrics_packs":
      return [{ id: "k", name: "kube-prometheus-stack", found: 1, total: 1, queries: [{ panel: "pod-cpu", label: "CPU", promql: "cpu", missing: [] }] }];
    case "metrics_range": {
      const { span } = args as { span: { start: number; end: number } };
      return [{ labels: { container: "app" }, points: [[span.start, 0.2], [span.end, 0.3]] }];
    }
    case "workload_rollouts":
      return [{ revision: 41, at: Math.floor(Date.now() / 1000) - 1200 }];
    case "resource_metrics":
      return null;
    case "run_cron_job":
      return JOB;
    case "cancel_metrics_range":
    case "suspend_cron_job":
    case "delete_resource":
    case "apply_resource":
    case "scale_resource":
      return null;
    case "resource_schema":
      return {};
    case "foreign_fields":
      return [];
  }
  throw new Error(`unexpected ${cmd}`);
});

const meta = {
  title: "Pages/ResourceView",
  component: ResourceView,
  args: {
    resource: { context: "k3d", group: "apps", kind: "Deployment", namespace: "shop", name: "web" },
    onOpen: fn(),
    onLogs: fn(),
    onShell: fn(),
    onForwarded: fn(),
    onSettings: fn(),
  },
  decorators: [(Story) => <div style={{ width: 640, height: 640 }}>{Story()}</div>],
  beforeEach: () => {
    detail = DETAIL;
    denied = () => false;
    cluster.mockClear();
    mockIPC((cmd, args) => cluster(cmd, args));
    return clearMocks;
  },
} satisfies Meta<typeof ResourceView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Delete says what deploys the object, as Scale does, and what goes with it. */
export const DeleteManaged: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Delete" }));
    const dialog = canvas.getByRole("dialog", { name: "Delete deployment web?" });
    await waitFor(() => expect(dialog).toHaveTextContent("This also deletes 2 pods and 2 ReplicaSets, with the rollback history."));
    await expect(canvas.getByRole("note")).toHaveTextContent("This Deployment is deployed by Argo CD app shop");
    await expect(canvas.getByRole("note")).toHaveTextContent("Self-heal is on, so Argo CD creates it again at once. To remove it for good, delete it in Git.");
  },
};

/** An Argo CD Application with the resources finalizer takes what it deployed with it. */
export const DeleteApplication: Story = {
  args: { resource: { context: "k3d", group: "argoproj.io", kind: "Application", namespace: "argocd", name: "shop" } },
  beforeEach: () => {
    detail = {
      ...DETAIL,
      object: {
        apiVersion: "argoproj.io/v1alpha1",
        kind: "Application",
        metadata: { ...DEPLOYMENT.metadata, name: "shop", namespace: "argocd", uid: "shop", finalizers: ["resources-finalizer.argocd.argoproj.io"] },
        spec: { destination: { server: "https://kubernetes.default.svc", namespace: "shop" } },
        status: { sync: { status: "Synced" }, health: { status: "Healthy" }, resources: ["web", "api"].map((name) => ({ group: "apps", kind: "Deployment", namespace: "shop", name, status: "Synced" })) },
      },
      children: [],
      argoApplication: null,
      provenance: { managedBy: null, deployedBy: null, lastWrittenBy: null },
    } as unknown as typeof DETAIL;
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Delete" }));
    await expect(canvas.getByRole("dialog", { name: "Delete application shop?" })).toHaveTextContent("Argo CD also deletes what this Application deployed: 2 objects (2 Deployment).");
  },
};

/** The Deployment as a later read returns it: its third generation runs `updated` new pods as revision 2. */
const rolled = (updated: number, resourceVersion: string) => ({
  ...DETAIL,
  object: {
    ...DEPLOYMENT,
    metadata: { ...DEPLOYMENT.metadata, resourceVersion, generation: 2, annotations: { "deployment.kubernetes.io/revision": "2" } },
    status: { ...DEPLOYMENT.status, observedGeneration: 2, updatedReplicas: updated },
  },
});

/** Replaces `from` with `to` in the open editor, as typing would. */
function change(canvasElement: HTMLElement, from: string, to: string) {
  const view = EditorView.findFromDOM(canvasElement.querySelector<HTMLElement>(".cm-content")!)!;
  const at = view.state.doc.toString().indexOf(from);
  view.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
}

/** After Apply the detail says what happened and follows the rollout; an edit meanwhile keeps its text. */
export const ApplyFollowsTheRollout: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit YAML" }));
    await canvas.findByRole("textbox", { name: "YAML of Deployment web" }, { timeout: 10_000 });
    change(canvasElement, "nginx:1", "nginx:2");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    const checks = canvas.getByRole("group", { name: "Checks" });
    await waitFor(() => expect(checks).toHaveTextContent("Accepted by the API server"));
    await expect(checks).toHaveTextContent("Replaces 2 pods, in a rolling update");
    await userEvent.click(canvas.getByRole("button", { name: /^Apply anyway/ }));
    detail = rolled(1, "2");
    await userEvent.click(canvas.getByRole("button", { name: "Apply anyway" }));
    tell({ changed: "2" });

    const result = await canvas.findByRole("region", { name: "Result of the last action" });
    await waitFor(() => expect(result).toHaveTextContent("Applied as revision 2"));
    await expect(result).toHaveTextContent("Rollout in progress: 1 of 2 updated.");
    await expect(result).toHaveTextContent("Self-heal is on, so Argo CD reverts this change at once.");

    await userEvent.click(canvas.getByRole("button", { name: "Edit YAML" }));
    await canvas.findByRole("textbox", { name: "YAML of Deployment web" });
    change(canvasElement, "replicas: 2", "replicas: 5");
    detail = rolled(2, "3");
    const reads = () => cluster.mock.calls.filter(([cmd]) => cmd === "resource_detail").length;
    const before = reads();
    tell({ changed: "3" });
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 5000 });
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web" })).toHaveTextContent("replicas: 5");

    await userEvent.click(canvas.getByRole("button", { name: /^Close/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Discard" }));
    await expect(await canvas.findByText("Rollout complete.", { exact: false })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(canvas.queryByRole("region", { name: "Result of the last action" })).toBeNull();
  },
};

/** The result of an action stays below the buttons, which keep their place, until it is dismissed. */
export const ScaleKeepsTheButtons: Story = {
  play: async ({ canvas }) => {
    const scale = await canvas.findByRole("button", { name: "Scale" });
    const place = scale.getBoundingClientRect();
    await userEvent.click(scale);
    await userEvent.click(canvas.getByRole("button", { name: "Scale deployment" }));
    const result = await canvas.findByRole("region", { name: "Result of the last action" });
    await expect(within(result).getByRole("status")).toHaveTextContent(/^Scaled to 2$/);
    await expect(canvas.getByRole("button", { name: "Scale" }).getBoundingClientRect()).toEqual(place);
    await userEvent.click(canvas.getByRole("tab", { name: "Events" }));
    await expect(canvas.getByRole("region", { name: "Result of the last action" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(canvas.queryByRole("region", { name: "Result of the last action" })).toBeNull();
  },
};

/** A deleted object offers nothing but to read it again, as Argo CD may have created it again. */
export const Deleted: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Delete" }));
    await userEvent.click(canvas.getByRole("button", { name: "Delete deployment" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(/^Deleted$/);
    await expect(canvas.queryByRole("tab")).toBeNull();
    await expect(canvas.getAllByRole("button")).toHaveLength(1);
    const again = canvas.getByRole("button", { name: "Read it again" });
    await expect(again).toHaveFocus();
    await userEvent.click(again);
    await expect(await canvas.findByRole("button", { name: "Delete" })).toBeVisible();
  },
};

const calls = (command: string) => cluster.mock.calls.filter(([cmd]) => cmd === command).length;

/** The detail follows its object: a burst of changes is one read, and a version it already shows none. */
export const FollowsItsObject: Story = {
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole("tab", { name: "YAML" });
    await userEvent.click(canvas.getByRole("tab", { name: "YAML" }));
    const yaml = await canvas.findByRole("textbox", { name: "YAML of Deployment web" }, { timeout: 10_000 });
    tell({ changed: "1" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await expect(calls("resource_detail")).toBe(1);

    detail = rolled(1, "4");
    for (const changed of ["2", "3", "4"]) tell({ changed });
    await waitFor(() => expect(yaml).toHaveTextContent('resourceVersion: "4"'));
    await expect(calls("resource_detail")).toBe(2);
    // The same editor, so its scroll position and folds stay.
    await expect(canvasElement.querySelector(".cm-content")).toBe(yaml);

    // At most one read a second while the object keeps changing.
    for (let version = 5; version < 25; version++) {
      detail = rolled(1, String(version));
      tell({ changed: String(version) });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await waitFor(() => expect(yaml).toHaveTextContent('resourceVersion: "24"'), { timeout: 3000 });
    await expect(calls("resource_detail")).toBeLessThanOrEqual(6);
  },
};

/** An object deleted on the cluster says so, and its watch ends until it is read again. */
export const DeletedOnTheCluster: Story = {
  play: async ({ canvas }) => {
    await canvas.findByRole("button", { name: "Delete" });
    tell("deleted");
    await expect(await canvas.findByRole("status")).toHaveTextContent(/^Deleted$/);
    await expect(canvas.getByText(/^It is gone from the cluster/)).toBeVisible();
    await waitFor(() => expect(calls("unwatch_resource")).toBe(1));
    await userEvent.click(canvas.getByRole("button", { name: "Read it again" }));
    await expect(await canvas.findByRole("button", { name: "Delete" })).toBeVisible();
    await expect(calls("watch_resource")).toBe(2);
  },
};

/** A user who may read but not watch the object still sees the rollout they started. */
export const FollowsARolloutWithoutAWatch: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Scale" }));
    tell("unwatched");
    detail = rolled(1, "2");
    await userEvent.click(canvas.getByRole("button", { name: "Scale deployment" }));
    const result = await canvas.findByRole("region", { name: "Result of the last action" });
    await waitFor(() => expect(result).toHaveTextContent("Rollout in progress"));
    detail = rolled(2, "3");
    await waitFor(() => expect(result).toHaveTextContent("Rollout complete."), { timeout: 4000 });
  },
};

/** The watch stops while the detail cannot be seen, and the version it starts with tells what was missed. */
export const PausesWhileHidden: Story = {
  render: (args) => {
    const [visible, setVisible] = useState(true);
    return (
      <PaneContext value={{ setFullWidth: () => {}, setDeleted: () => {}, visible }}>
        <button onClick={() => setVisible(!visible)}>Other tab</button>
        <ResourceView {...args} />
      </PaneContext>
    );
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("button", { name: "Delete" });
    await waitFor(() => expect(calls("watch_resource")).toBe(1));
    const other = canvas.getByRole("button", { name: "Other tab" });
    await userEvent.click(other);
    await waitFor(() => expect(calls("unwatch_resource")).toBe(1));
    detail = rolled(2, "2");
    await userEvent.click(other);
    await waitFor(() => expect(calls("watch_resource")).toBe(2));
    await expect(calls("resource_detail")).toBe(1);
    tell({ changed: "2" });
    await waitFor(() => expect(calls("resource_detail")).toBe(2));
  },
};

/** The Revisions tab compares a revision with the running one, and rolls back to it through the diff, the dry run and a confirm. */
export const RollBack: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("tab", { name: "Revisions" }));
    const table = await canvas.findByRole("grid", { name: "Revisions" });
    const rows = await waitFor(() => {
      const rows = within(table).getAllByRole("row").slice(1);
      expect(rows).toHaveLength(3);
      return rows;
    });
    await expect(rows[0]).toHaveTextContent(/^41Running now. Image, 1 variable, rolled out again/);
    await expect(rows[1]).toHaveTextContent(/^33Image, 1 variable/);
    await expect(rows[2]).toHaveTextContent(/^22Oldest kept/);
    // The one before the running one, until another is picked.
    await expect(rows[1]).toHaveAttribute("aria-selected", "true");
    rows[1].focus();
    await userEvent.keyboard("j{Enter}");
    await expect(rows[2]).toHaveAttribute("aria-selected", "true");
    const comparison = canvas.getByRole("region", { name: "Comparison" });
    await expect(comparison).toHaveTextContent("Revision 2 compared with 4, running now Image");
    await expect(await canvas.findByRole("textbox", { name: "Pod template of web, Revision 2" }, { timeout: 10_000 })).toHaveTextContent("nginx:2");
    await expect(within(comparison).getByRole("note")).toHaveTextContent("Self-heal is on, so Argo CD reverts this change at once.");

    await userEvent.click(canvas.getByRole("button", { name: "Roll back to revision 2" }));
    const checks = await canvas.findByRole("group", { name: "Checks" }, { timeout: 10_000 });
    await waitFor(() => expect(checks).toHaveTextContent("Accepted by the API server"));
    await expect(checks).toHaveTextContent("Replaces 2 pods, in a rolling update");
    await expect(canvas.getByRole("textbox", { name: "YAML of Deployment web, your version" })).toHaveTextContent("nginx:2");
    await userEvent.click(canvas.getByRole("button", { name: /^Apply anyway/ }));
    const dialog = canvas.getByRole("dialog", { name: "Roll back deployment web to revision 2?" });
    await expect(dialog).toHaveTextContent("Self-heal is on, so Argo CD reverts this change at once.");
    await expect(applies()).toEqual([{ dryRun: true, image: "nginx:2", resourceVersion: "1" }]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Roll back deployment" }));
    await expect(await canvas.findByRole("region", { name: "Result of the last action" })).toHaveTextContent("Rolled back to revision 2");
    await expect(applies()[1]).toEqual({ dryRun: false, image: "nginx:2", resourceVersion: "1" });
  },
};

const applies = () =>
  cluster.mock.calls
    .filter(([cmd]) => cmd === "apply_resource")
    .map(([, args]) => {
      const { object, dryRun } = args as { object: typeof DEPLOYMENT; dryRun: boolean };
      return { dryRun, image: object.spec.template.spec.containers[0].image, resourceVersion: object.metadata.resourceVersion };
    });

/** On production, a rollback of an object nothing deploys asks for its name, as a restart does. */
export const RollBackOnProduction: Story = {
  args: { settings: { environment: "production" } },
  beforeEach: () => {
    detail = { ...DETAIL, provenance: { managedBy: null, deployedBy: null, lastWrittenBy: null }, argoApplication: null };
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("tab", { name: "Revisions" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Roll back to revision 3" }));
    const apply = await canvas.findByRole("button", { name: "Apply" }, { timeout: 10_000 });
    await waitFor(() => expect(apply).toBeEnabled());
    await userEvent.click(apply);
    const dialog = canvas.getByRole("dialog", { name: "Roll back deployment web to revision 3?" });
    await expect(within(dialog).getByRole("button", { name: "Roll back deployment" })).toBeDisabled();
    await userEvent.type(within(dialog).getByRole("textbox"), "web");
    await userEvent.click(within(dialog).getByRole("button", { name: "Roll back deployment" }));
    await expect(await canvas.findByRole("region", { name: "Result of the last action" })).toHaveTextContent("Rolled back to revision 3");
  },
};

/** Read-only mode compares the revisions and offers no rollback. */
export const RevisionsReadOnly: Story = {
  args: { settings: { safety: { readOnly: true } } },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("tab", { name: "Revisions" }));
    await expect(await canvas.findByRole("region", { name: "Comparison" })).toHaveTextContent("Revision 3 compared with 4");
    await expect(canvas.queryByRole("button", { name: /^Roll back/ })).toBeNull();
  },
};

const CRON = { context: "k3d", group: "batch", kind: "CronJob", namespace: "shop", name: "backup" };

/** Run now makes a Job of the CronJob and opens the logs of its pods. */
export const RunCronJob: Story = {
  args: { resource: CRON },
  beforeEach: () => {
    detail = CRONJOB(false);
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Run now" }));
    const dialog = canvas.getByRole("dialog", { name: "Run cronjob backup?" });
    await expect(args.onLogs).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Run cronjob" }));
    await waitFor(() =>
      expect(args.onLogs).toHaveBeenCalledWith({ context: "k3d", namespace: "shop", label: "job/backup-manual-1", selector: "batch.kubernetes.io/controller-uid=j", containers: ["dump"] }),
    );
    await expect(await canvas.findByRole("region", { name: "Result of the last action" })).toHaveTextContent("Run started");
  },
};

/** Suspend says what may resume the schedule again, and gives way to Resume. */
export const SuspendCronJob: Story = {
  args: { resource: CRON },
  beforeEach: () => {
    detail = CRONJOB(false);
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Suspend" }));
    const dialog = canvas.getByRole("dialog", { name: "Suspend cronjob backup?" });
    await expect(within(dialog).getByRole("note")).toHaveTextContent("This CronJob is deployed by Argo CD app shop");
    detail = CRONJOB(true);
    await userEvent.click(within(dialog).getByRole("button", { name: "Suspend cronjob" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Resume" }));
    await expect(canvas.queryByRole("button", { name: "Suspend" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Resume cronjob" }));
    await waitFor(() => expect(cluster.mock.calls.filter(([cmd]) => cmd === "suspend_cron_job").map(([, args]) => (args as { suspended: boolean }).suspended)).toEqual([true, false]));
  },
};

/** A user who may not create Jobs still suspends; read-only mode offers neither. */
export const RunCronJobDenied: Story = {
  args: { resource: CRON },
  beforeEach: () => {
    detail = CRONJOB(false);
    denied = ({ verb, kind }) => verb === "create" && kind === "Job";
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Run now" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Run now" })).toHaveAccessibleDescription(/may not create jobs.batch in shop/);
    await expect(canvas.getByRole("button", { name: "Suspend" })).toBeEnabled();
  },
};

export const CronJobReadOnly: Story = {
  args: { resource: CRON, settings: { safety: { readOnly: true } } },
  beforeEach: () => {
    detail = CRONJOB(false);
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("tab", { name: "YAML" });
    for (const name of ["Run now", "Suspend"]) await expect(canvas.queryByRole("button", { name })).toBeNull();
  },
};

/** The Metrics tab of a pod marks the rollouts of the workload that controls it. */
export const RolloutsOnMetrics: Story = {
  args: {
    resource: { context: "k3d", group: "", kind: "Pod", namespace: "shop", name: "web-1" },
    settings: { metrics: { history: { via: "url", url: "http://prometheus.test", auth: "none" } } },
  },
  beforeEach: () => {
    const ownerReferences = [{ apiVersion: "apps/v1", kind: "ReplicaSet", name: "web-5d4f", uid: "r", controller: true }];
    detail = {
      ...DETAIL,
      object: { apiVersion: "v1", kind: "Pod", metadata: { name: "web-1", namespace: "shop", uid: "web-1", resourceVersion: "1", ownerReferences }, spec: { containers: [{ name: "app" }] }, status: { phase: "Running" } },
    };
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("tab", { name: "Metrics" }));
    await waitFor(() => expect(cluster).toHaveBeenCalledWith("workload_rollouts", { context: "k3d", kind: "ReplicaSet", namespace: "shop", name: "web-5d4f" }));
    await expect((await canvas.findAllByText("revision 41")).length).toBeGreaterThan(0);
  },
};

const RUNNING_POD = {
  ...DETAIL,
  object: {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: "web-a", namespace: "shop", uid: "web-a", resourceVersion: "1", creationTimestamp: "2026-12-01T00:00:00Z" },
    spec: { containers: [{ name: "web", image: "nginx:1" }] },
    status: {
      phase: "Running",
      ephemeralContainerStatuses: [
        { name: "debugger-old", state: { running: {} } },
        { name: "debugger-gone", state: { terminated: { exitCode: 0 } } },
      ],
    },
  },
  children: [],
};

/** The debug container opens a shell of its own, and Shell offers the ones that still run. */
export const Debug: Story = {
  args: { resource: { context: "k3d", group: "", kind: "Pod", namespace: "shop", name: "web-a" } },
  beforeEach: () => {
    detail = RUNNING_POD;
    mockIPC((cmd, args) => (cmd === "start_debug" ? "debugger-new" : cluster(cmd, args)));
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Shell" }));
    await expect(args.onShell).toHaveBeenLastCalledWith({ context: "k3d", namespace: "shop", pod: "web-a", containers: ["web", "debugger-old"] });
    await userEvent.click(canvas.getByRole("button", { name: "Debug" }));
    await userEvent.click(canvas.getByRole("button", { name: "Start debug container" }));
    await waitFor(() => expect(args.onShell).toHaveBeenLastCalledWith({ context: "k3d", namespace: "shop", pod: "web-a", containers: ["debugger-new"] }));
    await expect(canvas.queryByRole("dialog")).toBeNull();
  },
};

/** The edit role lacks the right, which the detail says before the attempt. */
export const DebugDenied: Story = {
  args: Debug.args,
  beforeEach: () => {
    detail = RUNNING_POD;
    mockIPC((cmd, args) =>
      cmd === "can_i" ? { allowed: (args as { subresource: string }).subresource !== "ephemeralcontainers", reason: "", plural: "pods" } : cluster(cmd, args),
    );
  },
  play: async ({ canvas }) => {
    const debug = await canvas.findByRole("button", { name: "Debug" });
    await expect(debug).toBeDisabled();
    await expect(debug).toHaveAccessibleDescription(/may not patch pods\/web-a\/ephemeralcontainers in shop/);
    await expect(canvas.getByRole("button", { name: "Shell" })).toBeEnabled();
  },
};

/** Read-only mode has no debug container, as it has no shell; a download only reads, and says what it saved. */
export const ReadOnlyPod: Story = {
  args: { ...Debug.args, settings: { safety: { readOnly: true } } },
  beforeEach: () => {
    detail = RUNNING_POD;
    mockIPC((cmd, args) => (cmd === "download_file" ? { size: 1200, warning: "tar: /tmp/a: file changed as we read it" } : cluster(cmd, args)));
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Download file" }));
    await expect(canvas.queryByRole("button", { name: "Debug" })).toBeNull();
    await userEvent.type(canvas.getByRole("textbox", { name: "Path in the container" }), "/tmp/a");
    await userEvent.click(canvas.getByRole("button", { name: "Choose where to save" }));
    const result = await canvas.findByRole("region", { name: "Result of the last action" });
    await expect(result).toHaveTextContent("Downloaded /tmp/a, 1.2 KB");
    await expect(result).toHaveTextContent("tar: /tmp/a: file changed as we read it");
  },
};
