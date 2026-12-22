import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { HelmReleases, type Release, type Revision } from "./HelmReleases";

// Sample data: a homelab cluster as `helm_releases` and `helm_history` return it.
const RELEASES: Release[] = [
  { name: "grafana", namespace: "monitoring", revision: "4", updated: "2026-11-20 09:12:44.1 +0100 CET", status: "deployed", chart: "grafana-8.5.0", appVersion: "11.1.0" },
  { name: "traefik", namespace: "kube-system", revision: "2", updated: "2026-11-02 18:40:03.9 +0100 CET", status: "failed", chart: "traefik-30.1.0", appVersion: "v3.1.2" },
  { name: "authentik", namespace: "auth", revision: "7", updated: "2026-11-23 08:01:10.2 +0100 CET", status: "pending-upgrade", chart: "authentik-2024.8.1", appVersion: "2024.8.1" },
];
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
  title: "Organisms/HelmReleases",
  component: HelmReleases,
  args: {
    cluster: "homelab",
    releases: RELEASES,
    selected: RELEASES[0],
    values: VALUES,
    history: HISTORY,
    denied: null,
    onSelect: fn(),
    onRefresh: fn(),
    onUpgrade: fn(),
    onRollback: fn(),
  },
} satisfies Meta<typeof HelmReleases>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("table", { name: "Releases" })).toHaveTextContent("pending-upgrade");
    await expect(canvas.getByRole("tabpanel", { name: "Values" })).toHaveTextContent("size: 5Gi");
    await userEvent.click(canvas.getByRole("button", { name: "traefik" }));
    await expect(args.onSelect).toHaveBeenCalledWith(RELEASES[1]);
    await userEvent.click(canvas.getByRole("button", { name: "Upgrade" }));
    await expect(args.onUpgrade).toHaveBeenCalled();
  },
};

/** Every revision but the deployed one can be rolled back to. */
export const History: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "History" }));
    await expect(canvas.queryByRole("button", { name: "Roll back to revision 4" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Roll back to revision 2" }));
    await expect(args.onRollback).toHaveBeenCalledWith(2);
  },
};

export const Loading: Story = { args: { releases: undefined, selected: undefined } };

export const Empty: Story = {
  args: { releases: [], selected: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No Helm releases on this cluster.")).toBeVisible();
  },
};

/** The helm binary is missing or the path in Settings > Clusters > Helm is wrong. */
export const MissingHelm: Story = {
  args: {
    releases: undefined,
    selected: undefined,
    error: 'Helm was not found at "helm". Install Helm, or set the path of its binary in Settings > Clusters > Helm.',
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Settings > Clusters > Helm");
  },
};

/** RBAC denies the writes: the actions stay visible, disabled, with why. */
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
    await expect(canvas.getByText("Your role in monitoring denies Upgrade.")).toBeVisible();
  },
};

/** Read-only mode, or a safety setting that refuses the writes: no actions. */
export const ReadOnly: Story = {
  args: { onUpgrade: undefined, onRollback: undefined, values: "", done: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: "Upgrade" })).toBeNull();
    await expect(canvas.getByText(/runs on the chart defaults/)).toBeVisible();
  },
};
