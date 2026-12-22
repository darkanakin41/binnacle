import type { Meta, StoryObj } from "@storybook/react-vite";
import { mockIPC } from "@tauri-apps/api/mocks";
import { expect, fn, userEvent } from "storybook/test";
import { Overview } from "./OverviewView";

const CAPACITY = { used: null, requested: 1, allocatable: 4 };
const READ = { failures: [], concerns: [], healthy: 131, metrics: false, cpu: CAPACITY, memory: CAPACITY, nodes: [], namespaces: [], workloads: [] };

/** The answers of the backend in order: an overview, or null for a cluster that does not answer. */
function answers(...reads: (typeof READ | null)[]) {
  let at = 0;
  mockIPC((command) => {
    if (command !== "cluster_overview") return null;
    const read = reads[Math.min(at++, reads.length - 1)];
    if (!read) throw { kind: "failed", message: "connect: connection refused" };
    return read;
  });
}

const meta = { title: "Views/Overview", component: Overview, args: { context: "homelab", onOpen: fn() } } satisfies Meta<typeof Overview>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A cluster that does not answer says so and offers another try. */
export const FirstReadFails: Story = {
  beforeEach: () => answers(null, READ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Cannot check homelab");
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByText(/131 objects checked/)).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** A failed refresh keeps the overview read before, with its age. */
export const RefreshFails: Story = {
  beforeEach: () => answers(READ, null),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/131 objects checked/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("The last refresh failed");
    await expect(canvas.getByText(/Showing the overview read at .* less than a minute old/)).toBeVisible();
    await expect(canvas.getByText(/131 objects checked/)).toBeVisible();
  },
};

const SOURCE = { via: "service", namespace: "monitoring", name: "prometheus", port: 9090, path: "" } as const;
const WITH_SOURCE = { metrics: { history: SOURCE, queries: { "cluster-cpu-throttling": "throttling" } } };

/** Answers the alerts query as `alerts` does, and the others with nothing. */
const withAlerts = (alerts: () => unknown) => () =>
  mockIPC((command, args) => {
    if (command === "cluster_overview") return READ;
    return (args as { query: string }).query.includes("ALERTS") ? alerts() : { series: 0, rows: [] };
  });

/** The alerts of the PromQL source show beside the problems. */
export const Alerts: Story = {
  args: { settings: WITH_SOURCE },
  beforeEach: withAlerts(() => ({ series: 1, rows: [{ labels: { alertname: "NodeMemoryHigh", severity: "warning", node: "nuc-03" }, value: String(Date.now() / 1000 - 7200) }] })),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("NodeMemoryHigh")).toBeVisible();
    await expect(canvas.getByText("warning, nuc-03, for 2h")).toBeVisible();
  },
};

/** A query that fails says so, and the overview still shows. */
export const AlertsFail: Story = {
  args: { settings: WITH_SOURCE },
  beforeEach: withAlerts(() => {
    throw { kind: "failed", message: "connect: connection refused" };
  }),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Cannot read the alerts");
    await expect(canvas.getByText(/131 objects checked/)).toBeVisible();
    await expect(canvas.queryByText(/no firing alert/)).toBeNull();
  },
};

/** Without a PromQL source nothing is asked and nothing is shown. */
export const NoAlertSource: Story = {
  beforeEach: () => answers(READ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/131 objects checked/)).toBeVisible();
    await expect(canvas.queryByText(/Firing alerts/)).toBeNull();
  },
};
