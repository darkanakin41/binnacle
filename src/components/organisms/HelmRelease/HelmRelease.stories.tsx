import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import type { Revision } from "../../../helm";
import { HelmRelease } from "./HelmRelease";

// Sample data: a release of a homelab cluster as `helm_values` and `helm_history` return it.
const HISTORY: Revision[] = [1, 2, 3, 4].map((revision) => ({
  revision,
  updated: `2026-11-${10 + revision * 2}T09:12:44.1+01:00`,
  status: revision === 4 ? "deployed" : "superseded",
  chart: revision < 3 ? "grafana-8.4.2" : "grafana-8.5.0",
  appVersion: "11.1.0",
  description: revision === 1 ? "Install complete" : "Upgrade complete",
}));
const VALUES = "persistence:\n  enabled: true\n  size: 5Gi\nadminUser: admin\n";

const meta = {
  title: "Organisms/HelmRelease",
  component: HelmRelease,
  args: { name: "grafana", namespace: "monitoring", values: VALUES, history: HISTORY, denied: null, onRetry: fn(), onUpgrade: fn(), onRollback: fn() },
  decorators: [(Story) => <div style={{ height: 480 }}>{Story()}</div>],
} satisfies Meta<typeof HelmRelease>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "grafana" })).toBeVisible();
    await expect(canvas.getByText("grafana-8.5.0")).toBeVisible();
    await expect(canvas.getByRole("tabpanel", { name: "Values" })).toHaveTextContent("size: 5Gi");
    await userEvent.click(canvas.getByRole("button", { name: "Upgrade" }));
    await expect(args.onUpgrade).toHaveBeenCalled();
  },
};

/** Every revision but the deployed one can be rolled back to. */
export const History: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("tab", { name: /^History/ }));
    await expect(canvas.queryByRole("button", { name: "Roll back to revision 4" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Roll back to revision 2" }));
    await expect(args.onRollback).toHaveBeenCalledWith(2);
  },
};

export const Loading: Story = {
  args: { values: undefined, history: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Reading the values...")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Upgrade" })).toBeNull();
  },
};

export const Failed: Story = {
  args: { values: undefined, history: undefined, error: "Error: release: not found" },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Cannot read release grafana");
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};

/** RBAC denies the writes: the actions stay visible, locked, with why. */
export const Denied: Story = {
  args: {
    denied: {
      reason: "Your user on homelab may not create secrets in monitoring.",
      command: "kubectl auth can-i create secrets -n monitoring --context homelab",
      request: "Please grant me create on secrets in monitoring on the cluster homelab.",
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Upgrade" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Upgrade" })).toHaveAccessibleDescription(/may not create secrets/);
    await expect(canvas.getByText("Your role in monitoring denies Upgrade and Roll back.")).toBeVisible();
  },
};

/** Read-only mode, or a safety setting that refuses the writes: no actions. */
export const ReadOnly: Story = {
  args: { onUpgrade: undefined, onRollback: undefined, values: "" },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: "Upgrade" })).toBeNull();
    await expect(canvas.getByText(/runs on the chart defaults/)).toBeVisible();
  },
};
