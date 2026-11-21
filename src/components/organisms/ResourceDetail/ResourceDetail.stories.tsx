import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ResourceDetail, type Detail } from "./ResourceDetail";

// Sample data, as `resource_detail` returns it. Links are never selected or disabled; the detail has loading and
// error states, and no hover of its own.
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const POD: Detail = {
  object: {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: "open-webui-6c8d9b7f4-q7m2x",
      namespace: "apps",
      uid: "5f0c1d1e-8a4b-4c55-9d1f-2b7e3c9a0f11",
      creationTimestamp: ago(3 * 1440),
      labels: { app: "open-webui", "pod-template-hash": "6c8d9b7f4" },
      annotations: { "kubectl.kubernetes.io/restartedAt": "2026-11-18T09:12:00Z" },
      ownerReferences: [{ apiVersion: "apps/v1", kind: "ReplicaSet", name: "open-webui-6c8d9b7f4", controller: true }],
    },
    spec: { nodeName: "k3s-w-2" },
    status: {
      phase: "Running",
      podIP: "10.42.2.118",
      conditions: [
        { type: "Ready", status: "False", reason: "ContainersNotReady", message: "containers with unready status: [open-webui]" },
        { type: "PodScheduled", status: "True" },
      ],
      containerStatuses: [{ name: "open-webui", state: { waiting: { reason: "CrashLoopBackOff" } } }],
    },
  },
  events: [
    { type: "Warning", reason: "BackOff", message: "Back-off restarting failed container open-webui", count: 61, last: ago(2) },
    { type: "Normal", reason: "Pulled", message: "Image ghcr.io/open-webui/open-webui:v0.6.18 already present", count: 15, last: ago(2) },
  ],
};

const DEPLOYMENT: Detail = {
  object: {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "forgejo", namespace: "apps", uid: "9a1b", creationTimestamp: ago(30 * 1440), labels: { app: "forgejo" } },
    status: {
      conditions: [
        { type: "Available", status: "True", reason: "MinimumReplicasAvailable", message: "Deployment has minimum availability." },
        { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable" },
      ],
    },
  },
  events: [],
};

const WIDGET: Detail = {
  object: {
    apiVersion: "e2e.binnacle.dev/v1",
    kind: "Widget",
    metadata: { name: "gear", namespace: "default", uid: "c0de", creationTimestamp: ago(5) },
  },
  events: null,
};

const meta = {
  title: "Organisms/ResourceDetail",
  component: ResourceDetail,
  args: { kind: "Pod", name: "open-webui-6c8d9b7f4-q7m2x", detail: POD, onOpen: fn() },
  decorators: [(Story) => <div style={{ width: 560, height: 640 }}>{Story()}</div>],
} satisfies Meta<typeof ResourceDetail>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Pod: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("CrashLoopBackOff")).toBeVisible();
    await expect(canvas.getByText("k3s-w-2", { selector: ".dmeta span" })).toBeVisible();
    await expect(canvas.getByText("ContainersNotReady", { exact: false })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Node k3s-w-2" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "", kind: "Node", namespace: "", name: "k3s-w-2" });
    // The owner shows in the header and among the related objects; both open it.
    const owners = canvas.getAllByRole("button", { name: "ReplicaSet open-webui-6c8d9b7f4" });
    await expect(owners).toHaveLength(2);
    await userEvent.click(owners[0]);
    await expect(args.onOpen).toHaveBeenLastCalledWith({ group: "apps", kind: "ReplicaSet", namespace: "apps", name: "open-webui-6c8d9b7f4" });
  },
};

export const Deployment: Story = {
  args: { kind: "Deployment", name: "forgejo", detail: DEPLOYMENT },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Available", { selector: ".pill" })).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Related" })).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Events" }));
    await expect(canvas.getByText("No events.")).toBeVisible();
  },
};

/** A custom resource: no status, no owner, and a user who may not list events. */
export const CustomResource: Story = {
  args: { kind: "Widget", name: "gear", detail: WIDGET },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("region", { name: "Conditions" })).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Events" }));
    await expect(canvas.getByText("You cannot list the events of this object.")).toBeVisible();
  },
};

export const Loading: Story = {
  args: { detail: undefined },
  play: async ({ canvasElement }) => {
    // A header inside a section has no banner role.
    await expect(canvasElement.querySelector(".dhead")).toHaveAttribute("aria-busy", "true");
  },
};

export const Failed: Story = {
  args: { detail: undefined, error: 'pods "open-webui-6c8d9b7f4-q7m2x" not found' },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("not found");
    await expect(canvasElement.querySelector(".dhead")).not.toHaveAttribute("aria-busy");
  },
};

/** The body scrolls and takes the focus after the tabs, so the keyboard reaches a long object. */
export const Focus: Story = {
  args: { detail: DEPLOYMENT, kind: "Deployment", name: "forgejo" },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveFocus();
    await userEvent.tab();
    await expect(canvasElement.querySelector(".dbody")).toHaveFocus();
  },
};

/** The YAML tab shows the object the overview read, without a second read. */
export const Yaml: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "YAML" }));
    const yaml = await canvas.findByRole("textbox", { name: "YAML of Pod open-webui-6c8d9b7f4-q7m2x" });
    await expect(yaml).toHaveTextContent("phase: Running");
    await expect(canvas.queryByRole("region", { name: "Metadata" })).toBeNull();
  },
};

/** The Events tab lists the object's events from the same read, warnings marked. */
export const Events: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("BackOff")).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Events" }));
    await expect(canvas.getByText("BackOff")).toBeVisible();
    await expect(canvas.getByRole("img", { name: "Warning" })).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Metadata" })).toBeNull();
  },
};
