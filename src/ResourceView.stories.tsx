import { EditorView } from "@codemirror/view";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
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
  argoApplication: { namespace: "argocd", name: "shop", automated: true, selfHeal: true },
  upstream: [],
  certificate: null,
  routes: [],
  nodeCapacity: null,
  volumeUsage: null,
  provenance: { managedBy: null, deployedBy: { kind: "Argo CD", name: "shop", confidence: "med", source: "annotation argocd.argoproj.io/tracking-id" }, lastWrittenBy: null },
};
const node = (kind: string, name: string) => ({ group: "apps", kind, name });

/** The detail the mocked cluster returns, which a story changes as a controller would. */
let detail: unknown;
const cluster = fn((cmd: string): unknown => {
  switch (cmd) {
    case "resource_detail":
      return detail;
    case "resource_relations":
      return [[node("Deployment", "web")], [node("ReplicaSet", "web-1"), node("ReplicaSet", "web-2")], [node("Pod", "web-a"), node("Pod", "web-b")]];
    case "can_i":
      return { allowed: true, reason: "", plural: "deployments" };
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
    mockIPC((cmd) => cluster(cmd));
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
    await userEvent.click(await canvas.findByRole("button", { name: "Edit YAML e" }));
    await canvas.findByRole("textbox", { name: "YAML of Deployment web" }, { timeout: 10_000 });
    change(canvasElement, "nginx:1", "nginx:2");
    await userEvent.click(canvas.getByRole("button", { name: /^Review changes/ }));
    const checks = canvas.getByRole("group", { name: "Checks" });
    await waitFor(() => expect(checks).toHaveTextContent("Accepted by the API server"));
    await expect(checks).toHaveTextContent("Replaces 2 pods, in a rolling update");
    await userEvent.click(canvas.getByRole("button", { name: /^Apply anyway/ }));
    detail = rolled(1, "2");
    await userEvent.click(canvas.getByRole("button", { name: "Apply anyway" }));

    const result = await canvas.findByRole("region", { name: "Result of the last action" });
    await waitFor(() => expect(result).toHaveTextContent("Applied as revision 2"));
    await expect(result).toHaveTextContent("Rollout in progress: 1 of 2 updated.");
    await expect(result).toHaveTextContent("Self-heal is on, so Argo CD reverts this change at once.");

    await userEvent.click(canvas.getByRole("button", { name: "Edit YAML e" }));
    await canvas.findByRole("textbox", { name: "YAML of Deployment web" });
    change(canvasElement, "replicas: 2", "replicas: 5");
    detail = rolled(2, "3");
    const reads = () => cluster.mock.calls.filter(([cmd]) => cmd === "resource_detail").length;
    const before = reads();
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
