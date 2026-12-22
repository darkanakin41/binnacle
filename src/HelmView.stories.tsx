import type { Meta, StoryObj } from "@storybook/react-vite";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { HelmView } from "./HelmView";
import type { Release } from "./helm";

// Sample data: the releases of a homelab cluster as `helm_releases` returns them.
const RELEASES: Release[] = [
  { name: "grafana", namespace: "monitoring", revision: "4", updated: "2026-11-20 09:12:44.1 +0100 CET", status: "deployed", chart: "grafana-8.5.0", appVersion: "11.1.0" },
  { name: "traefik", namespace: "kube-system", revision: "2", updated: "2026-11-02 18:40:03.9 +0100 CET", status: "failed", chart: "traefik-30.1.0", appVersion: "v3.1.2" },
  { name: "authentik", namespace: "auth", revision: "7", updated: "2026-11-23 08:01:10.2 +0100 CET", status: "pending-upgrade", chart: "authentik-2024.8.1", appVersion: "2024.8.1" },
];
const NO_HELM = 'Helm was not found at "helm". Install Helm, or set the path of its binary in Settings > Clusters > Helm.';

let answer: () => Release[];

const meta = {
  title: "Organisms/HelmView",
  component: HelmView,
  args: { context: "homelab", cluster: "homelab", changes: 0, onOpen: fn(), onClose: fn() },
  beforeEach: () => {
    answer = () => RELEASES;
    mockIPC((command) => (command === "helm_releases" ? answer() : null));
    return clearMocks;
  },
  decorators: [(Story) => <div style={{ height: 360 }}>{Story()}</div>],
} satisfies Meta<typeof HelmView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The rows, the filter and the keys of the other lists. */
export const Default: Story = {
  play: async ({ canvas, args }) => {
    const failed = await canvas.findByRole("row", { name: /traefik/ });
    await expect(canvas.getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["Status \u2191", "Name", "Namespace", "Chart", "App version", "Revision", "Updated"]);
    await expect(canvas.getAllByRole("row")[1]).toBe(failed);
    await expect(failed.getBoundingClientRect().height).toBe(28);
    await expect(canvas.getByRole("button", { name: /^Problems/ })).toHaveTextContent("1");
    failed.focus();
    await userEvent.keyboard("j{Enter}");
    await expect(args.onOpen).toHaveBeenCalledWith({ namespace: "auth", name: "authentik" });
    await userEvent.keyboard("/graf");
    await waitFor(() => expect(canvas.getAllByRole("row")).toHaveLength(2));
    await expect(canvas.getByRole("row", { name: /grafana/ })).toBeVisible();
    await expect(canvas.getByText("1 of 3 Helm releases")).toBeVisible();
  },
};

/** The helm binary is missing or the path in Settings > Clusters > Helm is wrong. */
export const MissingHelm: Story = {
  beforeEach: () => {
    answer = () => {
      throw { kind: "failed", message: NO_HELM };
    };
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(NO_HELM)).toBeVisible();
    answer = () => RELEASES;
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByRole("row", { name: /grafana/ })).toBeVisible();
  },
};

export const Empty: Story = {
  beforeEach: () => {
    answer = () => [];
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No Helm releases in this cluster.")).toBeVisible();
  },
};
