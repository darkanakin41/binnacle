import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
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

/** What the mocked cluster answers to a command. */
const cluster = fn((cmd: string): unknown => {
  switch (cmd) {
    case "resource_detail":
      return DETAIL;
    case "resource_relations":
      return [[node("Deployment", "web")], [node("ReplicaSet", "web-1"), node("ReplicaSet", "web-2")], [node("Pod", "web-a"), node("Pod", "web-b")]];
    case "can_i":
      return { allowed: true, reason: "", plural: "deployments" };
    case "delete_resource":
      return null;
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
