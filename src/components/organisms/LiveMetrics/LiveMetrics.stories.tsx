import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { LiveMetrics } from "./LiveMetrics";

// Sample data, as `useLiveMetrics` keeps it: 13 samples, three minutes at 15 s. Nothing is selected or disabled; the
// view has loading and error states, and no hover of its own.
const MI = 2 ** 20;
const SAMPLES = Array.from({ length: 13 }, (_, i) => ({ cpu: 0.29 + 0.03 * Math.sin(i / 1.7), memory: (405 + 1.5 * i + 4 * Math.sin(i)) * MI }));
const POD = {
  source: "metricsApi",
  usage: null,
  containers: [
    { name: "payments-api", cpu: "306m", memory: "377Mi" },
    { name: "envoy", cpu: "6m", memory: "41Mi" },
  ],
} as const;

const meta = {
  title: "Organisms/LiveMetrics",
  component: LiveMetrics,
  args: { samples: SAMPLES, latest: { ...POD, containers: [...POD.containers] }, bounds: { cpu: 1, memory: 1024 * MI }, boundLabel: "limit" },
} satisfies Meta<typeof LiveMetrics>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A pod on a cluster with only the metrics API: live values and the samples since the view opened, no history. */
export const LiveOnlyPod: Story = {
  args: { restarts: { "payments-api": 14, envoy: 0 } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "CPU" })).toHaveTextContent("312m31% of 1 limit");
    await expect(canvas.getByRole("region", { name: "Memory" })).toHaveTextContent("418Mi41% of 1Gi limit");
    await expect(canvas.getByRole("img", { name: "CPU samples since the view opened" })).toBeVisible();
    await expect(canvas.getByRole("row", { name: "envoy 6m 41Mi 0" })).toBeVisible();
    await expect(canvas.getByRole("row", { name: "payments-api 306m 377Mi 14" })).toBeVisible();
    await expect(canvas.getByText(/Live only: metrics.k8s.io/)).toBeVisible();
  },
};

/** A pod without limits, read from the kubelet as the cluster serves no metrics API. */
export const KubeletNoLimits: Story = {
  args: { latest: { ...POD, source: "kubelet", containers: [...POD.containers] }, bounds: {} },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "CPU" })).toHaveTextContent("No limit set");
    await expect(canvas.getByText(/the kubelet stats summary/)).toBeVisible();
  },
};

/** A node compares its use to its allocatable. */
export const Node: Story = {
  args: {
    samples: SAMPLES.map(({ cpu, memory }) => ({ cpu: cpu * 12, memory: memory * 70 })),
    latest: { source: "metricsApi", usage: { cpu: "3500m", memory: "28876Mi" }, containers: [] },
    bounds: { cpu: 8, memory: 32 * 1024 * MI },
    boundLabel: "allocatable",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "CPU" })).toHaveTextContent("44% of 8 allocatable");
    await expect(canvas.queryByRole("table")).toBeNull();
  },
};

export const FirstSample: Story = { args: { samples: [], latest: undefined } };

/** Neither the metrics API nor the kubelet answered. */
export const NoMetrics: Story = {
  args: {
    samples: [],
    latest: undefined,
    error:
      'No metrics: metrics.k8s.io answered "the server could not find the requested resource", and the kubelet stats summary, which needs get on nodes/proxy, answered "nodes "k3s-w-2" is forbidden".',
    onSetUp: fn(),
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("region", { name: "No metrics" })).toHaveTextContent("Install metrics-server");
    await userEvent.click(canvas.getByRole("button", { name: "Set up metrics" }));
    await expect(args.onSetUp).toHaveBeenCalled();
  },
};

/** A sample failed after others: the values stay, with the reason. */
export const SampleFailed: Story = {
  args: { error: "the connection to the API server timed out" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("The last sample failed");
  },
};
