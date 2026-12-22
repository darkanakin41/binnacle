import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { formatCpu, formatMemory } from "../../../metrics";
import { TimeChart, type Line } from "./TimeChart";

// Sample data: an hour at a 1m step, ending now. The chart has no hover, focus or disabled state of its own.
const MI = 2 ** 20;
const END = Math.floor(Date.now() / 1000);
const START = END - 3600;
const line = (label: string, value: (i: number) => number): Line => ({ label, points: Array.from({ length: 61 }, (_, i) => [START + i * 60, value(i)]) });

const meta = {
  title: "Molecules/TimeChart",
  component: TimeChart,
  args: { title: "CPU, per container", start: START, end: END, step: 60, format: formatCpu, lines: [line("app", (i) => 0.3 + 0.1 * Math.sin(i / 5))] },
} satisfies Meta<typeof TimeChart>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A pod's memory per container, killed each time it reaches its limit. */
export const PodMemory: Story = {
  args: {
    title: "Memory, per container",
    format: formatMemory,
    wide: true,
    lines: [line("open-webui", (i) => ((i % 20) * 52 + 40) * MI), line("litestream", () => 41 * MI)],
    references: [
      { kind: "limit", value: 1024 * MI, label: "limit open-webui" },
      { kind: "request", value: 512 * MI, label: "request open-webui" },
    ],
    kills: [START + 19 * 60, START + 39 * 60, START + 59 * 60],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Memory, per container" })).toHaveTextContent("open-webuilitestreamlimit open-webuirequest open-webuiOOMKilled");
    await expect(canvas.getByText("limit open-webui 1Gi")).toBeInTheDocument();
    await expect(canvas.getAllByText("OOMKilled", { selector: "title" })).toHaveLength(3);
  },
};

/** A pod's CPU against its request and limit. */
export const PodCpu: Story = {
  args: {
    references: [
      { kind: "limit", value: 1 },
      { kind: "request", value: 0.25 },
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("limit 1")).toBeInTheDocument();
    await expect(canvas.getByText("request 250m")).toBeInTheDocument();
    await expect(canvas.getByText("now")).toBeInTheDocument();
  },
};

/** Rollouts of the workload, to compare the lines before and after; two close ones share the room for a label. */
export const Rollouts: Story = {
  args: {
    wide: true,
    rollouts: [
      { revision: 38, at: START - 60 },
      { revision: 39, at: START + 120 },
      { revision: 40, at: START + 2400 },
      { revision: 41, at: START + 2460 },
      { revision: 42, at: START + 2520 },
    ],
  },
  play: async ({ canvas, canvasElement }) => {
    await expect([...canvasElement.querySelectorAll(".rollout text")].map((text) => text.textContent)).toEqual(["revision 39", "revision 40", "revision 42"]);
    await expect(canvas.getAllByText(/^Rollout of revision 4/, { selector: "title" })).toHaveLength(3);
    await expect(canvas.getByRole("region")).toHaveTextContent(/rollout$/);
  },
};

/** Network in and out; a scrape gap breaks the lines. */
export const Network: Story = {
  args: {
    title: "Network",
    format: (bytes) => `${formatMemory(bytes)}/s`,
    lines: [line("in", (i) => (30 + 5 * Math.sin(i)) * 1024), line("out", (i) => (12 + 3 * Math.cos(i)) * 1024)].map(({ label, points }) => ({
      label,
      points: points.filter(([time]) => time < START + 1500 || time > START + 1800),
    })),
  },
  play: async ({ canvasElement }) => {
    const paths = [...canvasElement.querySelectorAll("path.line")].map((path) => path.getAttribute("d") ?? "");
    await expect(paths.every((d) => d.split("M").length === 3)).toBe(true);
  },
};

/** A node's memory against its allocatable and the kubelet's eviction threshold. */
export const NodeMemory: Story = {
  args: {
    title: "Memory used",
    format: formatMemory,
    lines: [line("used", (i) => (26 + i / 30) * 1024 * MI)],
    references: [
      { kind: "allocatable", value: 31.3 * 1024 * MI },
      { kind: "eviction", value: 31.8 * 1024 * MI },
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("eviction 31.8Gi")).toBeInTheDocument();
    await expect(canvas.getByText("allocatable 31.3Gi")).toBeInTheDocument();
  },
};

/** An autoscaler's replicas between its minimum and maximum. */
export const HpaReplicas: Story = {
  args: {
    title: "Replicas",
    format: (count) => `${Math.round(count)}`,
    lines: [line("replicas", (i) => Math.min(4, 1 + Math.floor(i / 12)))],
    references: [
      { kind: "max", value: 4 },
      { kind: "min", value: 1 },
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("max 4")).toBeInTheDocument();
    await expect(canvas.getByText("min 1")).toBeInTheDocument();
  },
};

/** An autoscaler's utilization against its target. */
export const HpaUtilization: Story = {
  args: {
    title: "Utilization of requests",
    format: (percent) => `${Math.round(percent)}%`,
    lines: [line("cpu", (i) => 60 + 25 * Math.sin(i / 8))],
    references: [{ kind: "target", value: 70, label: "target cpu" }],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("target cpu 70%")).toBeInTheDocument();
  },
};

/** A fixed range in the past labels its times by clock, not by "now". */
export const FixedRange: Story = {
  args: { start: START - 86400, end: END - 86400, lines: [line("app", () => 0.2)].map(({ label, points }) => ({ label, points: points.map(([time, value]) => [time - 86400, value] as [number, number]) })) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("now")).toBeNull();
  },
};
