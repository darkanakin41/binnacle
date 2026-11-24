import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { PortForwardList, type RunningForward } from "./PortForwardList";

// Sample data, as forwards.html shows it. Rows are selectable to move the row cursor; none is selected here.
const NOW = Date.parse("2026-11-24T12:00:00Z");
const minutesAgo = (minutes: number) => NOW - minutes * 60_000;

const FORWARDS: RunningForward[] = [
  { id: 1, context: "homelab", namespace: "monitoring", kind: "Service", name: "grafana", port: 80, localPort: 3000, pod: "grafana-6b7c8d9f5-h2j4k", startedAt: minutesAgo(134) },
  { id: 2, context: "homelab", namespace: "argocd", kind: "Service", name: "argocd-server", port: 443, localPort: 8080, pod: "argocd-server-79b8c6d5f4-j6h3n", startedAt: minutesAgo(38) },
  { id: 3, context: "homelab", namespace: "apps", kind: "Service", name: "paperless-db", port: 5432, localPort: 5432, error: "pod restarted, moving to paperless-db-1", startedAt: minutesAgo(1560) },
  { id: 4, context: "homelab", namespace: "monitoring", kind: "Service", name: "prometheus-operated", port: 9090, localPort: 9090, failed: "Port 9090 is already used on this computer" },
];

const SETTINGS = {
  homelab: {
    forwards: FORWARDS.slice(0, 3).map(({ namespace, kind, name, port, localPort }) => ({ namespace, kind, name, port, localPort })),
  },
};

const meta = {
  title: "Organisms/PortForwardList",
  component: PortForwardList,
  args: {
    forwards: FORWARDS,
    settings: SETTINGS,
    title: "Port forwards",
    now: NOW,
    onStop: fn(),
    onRestore: fn(),
    onNew: fn(),
  },
} satisfies Meta<typeof PortForwardList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "Port forwards 3 running, 1 failed in homelab" })).toBeVisible();
    const grafana = canvas.getByRole("row", { name: /127\.0\.0\.1:3000/ });
    await expect(within(grafana).getByRole("link", { name: "Open" })).toHaveAttribute("href", "http://localhost:3000");
    await expect(within(grafana).getByText("2h")).toBeVisible();
    await expect(within(grafana).getByRole("switch", { name: "Restore on launch" })).toBeChecked();
    // A failed forward has no port to open.
    const failed = canvas.getByRole("row", { name: /127\.0\.0\.1:9090/ });
    await expect(within(failed).queryByRole("link", { name: "Open" })).toBeNull();
    await expect(within(failed).getByText("Failed")).toBeVisible();

    await userEvent.click(within(failed).getByRole("switch", { name: "Restore on launch" }));
    await expect(args.onRestore).toHaveBeenCalledWith(FORWARDS[3], true);
    await userEvent.click(within(grafana).getByRole("button", { name: "Stop" }));
    await expect(args.onStop).toHaveBeenCalledWith([FORWARDS[0]]);
  },
};

export const NewWithN: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("button", { name: "New port forward n" })).toHaveAttribute("aria-keyshortcuts", "n");
    // The row cursor keeps the focus in the list, where n starts a new forward.
    await userEvent.click(canvas.getByRole("row", { name: /127\.0\.0\.1:8080/ }));
    await userEvent.keyboard("n");
    await expect(args.onNew).toHaveBeenCalledOnce();
  },
};

export const StopAllConfirms: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Stop all" }));
    const dialog = canvas.getByRole("dialog", { name: "Stop 4 port forwards?" });
    await expect(args.onStop).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Stop all" }));
    await expect(args.onStop).toHaveBeenCalledWith(FORWARDS);
  },
};

export const StopTheOnlyOne: Story = {
  args: { forwards: FORWARDS.slice(0, 1) },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Stop all" }));
    await expect(args.onStop).toHaveBeenCalledWith(FORWARDS.slice(0, 1));
    await expect(canvas.queryByRole("dialog")).toBeNull();
  },
};

/** As a cluster's settings show it: under the section's heading, with no new forward. */
export const InClusterSettings: Story = {
  args: { title: undefined, onNew: undefined, forwards: FORWARDS.slice(0, 2) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading")).toBeNull();
    await expect(canvas.getByText("2 running in homelab")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /New port forward/ })).toBeNull();
  },
};

export const Empty: Story = {
  args: { forwards: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No port forwards. Start one from the header of a pod or a service.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Stop all" })).toBeNull();
  },
};
