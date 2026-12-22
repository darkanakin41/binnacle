import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import type { Alert } from "../../../alerts";
import { FiringAlerts } from "./FiringAlerts";

// Sample data: alerts read at a fixed time, so their ages stay the same.
const AT = Date.UTC(2026, 11, 22, 12);
const alert = (name: string, severity: string, object: string, minutes: number | null): Alert => ({ name, severity, object, since: minutes === null ? null : AT / 1000 - minutes * 60 });

const meta = {
  title: "Organisms/ClusterOverview/FiringAlerts",
  component: FiringAlerts,
  args: {
    source: { via: "service", namespace: "monitoring", name: "prometheus", port: 9090, path: "" },
    at: AT,
    firing: { alerts: [alert("KubePodCrashLooping", "critical", "shop/checkout-worker", 18), alert("NodeMemoryHigh", "warning", "nuc-03", 120), alert("Custom", "", "", null)], quiet: ["Watchdog"] },
  },
  decorators: [(Story) => <div style={{ width: 340 }}>{Story()}</div>],
} satisfies Meta<typeof FiringAlerts>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: /^Firing alerts, 3/ })).toBeVisible();
    const rows = canvas.getAllByRole("listitem");
    await expect(rows[0]).toHaveTextContent("KubePodCrashLoopingcritical, shop/checkout-worker, for 18m");
    await expect(rows[1]).toHaveTextContent("NodeMemoryHighwarning, nuc-03, for 2h");
    await expect(rows[2]).toHaveTextContent("Customno severity, start unknown");
    await expect(canvas.getByText("Not listed, severity none: Watchdog.")).toBeVisible();
  },
};

export const None: Story = {
  args: { firing: { alerts: [], quiet: [] } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("This source has no firing alert.")).toBeVisible();
  },
};

/** A failed query is not a cluster without alerts. */
export const Failed: Story = {
  args: { firing: undefined, error: "connect: connection refused" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Cannot read the alerts, so some may be firing: connect: connection refused");
    await expect(canvas.queryByText(/no firing alert/)).toBeNull();
  },
};

export const Reading: Story = { args: { firing: undefined } };

export const Many: Story = {
  args: { firing: { alerts: Array.from({ length: 30 }, (_, i) => alert("KubePodNotReady", "warning", `load/sim-${i}`, i + 1)), quiet: [] } },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("listitem")).toHaveLength(8);
    await userEvent.click(canvas.getByRole("button", { name: "Show all 30" }));
    await expect(canvas.getAllByRole("listitem")).toHaveLength(30);
  },
};
