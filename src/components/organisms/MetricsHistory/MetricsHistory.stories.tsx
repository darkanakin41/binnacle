import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, spyOn, userEvent, waitFor, within } from "storybook/test";
import { Button } from "../../atoms/Button/Button";
import { historyPanels, noSource, packQueries, queryProblem, topPods, type QueryOf, type Run } from "../../../history";
import type { HistorySource, Probe, Series } from "../../../metrics";
import type { KubeObject } from "../ResourceDetail/summary";
import { MetricsHistory, Pressure, ProblemCard, TIMEOUT_MS } from "./MetricsHistory";

// Sample data: each query answers a wave over the span it is asked for, as a Prometheus of kube-prometheus-stack
// would. The view has no hover or disabled state; the range buttons are a Segmented, whose states its own stories show.
const MI = 2 ** 20;
const SOURCE: HistorySource = { via: "service", namespace: "monitoring", name: "prometheus-operated", port: 9090, path: "" };
const wave =
  (labels: Record<string, string>[], value: (i: number, series: number) => number): Run =>
  (span) =>
    Promise.resolve(
      labels.map((labels, series) => ({
        labels,
        points: Array.from({ length: Math.floor((span.end - span.start) / span.step) + 1 }, (_, i): [number, number] => [span.start + i * span.step, value(i, series)]),
      })),
    );
const ANSWERS: Record<string, Run> = {
  "pod-memory": wave([{ container: "open-webui" }, { container: "litestream" }], (i, series) => (series ? 41 : (i % 40) * 26 + 40) * MI),
  "pod-oom-kills": wave([{ container: "open-webui" }], (i) => (i % 40 === 39 ? 1 : 0)),
  "pod-cpu": wave([{ container: "open-webui" }, { container: "litestream" }], (i, series) => (series ? 0.003 : 0.4 + 0.2 * Math.sin(i / 6))),
  "pod-network-receive": wave([{}], (i) => (30 + 6 * Math.sin(i / 4)) * 1024),
  "pod-network-transmit": wave([{}], (i) => (12 + 3 * Math.cos(i / 5)) * 1024),
  "node-memory": wave([{}], (i) => (26 + i / 60) * 1024 * MI),
  "node-cpu": wave([{}], (i) => 3.5 + Math.sin(i / 9)),
  "node-disk-available": wave([{}], (i) => (14 - i / 40) * 1024 * MI),
  "node-network-receive": wave([{}], (i) => (14 + 2 * Math.sin(i / 3)) * 1024 * 1024),
  "node-network-transmit": wave([{}], (i) => (4 + Math.cos(i / 3)) * 1024 * 1024),
  "node-pods-memory": wave(
    [
      { namespace: "monitoring", pod: "loki-0" },
      { namespace: "monitoring", pod: "prometheus-0" },
      { namespace: "apps", pod: "forgejo-6f8c7d9b5-v2m4x" },
    ],
    (_, series) => [540, 1434, 318][series] * MI,
  ),
  "node-pods-cpu": wave([{ namespace: "monitoring", pod: "loki-0" }], () => 0.034),
  "hpa-replicas": wave([{}], (i) => Math.min(4, 1 + Math.floor(i / 15))),
  "hpa-utilization": wave([{ metric_name: "cpu" }, { metric_name: "memory" }], (i, series) => (series ? 61 : 60 + 25 * Math.sin(i / 8))),
};
const answering: QueryOf = (panel) => ANSWERS[panel];

const POD: KubeObject = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "open-webui-6c8d9b7f4-q7m2x", namespace: "apps" },
  spec: {
    containers: [
      { name: "open-webui", resources: { requests: { cpu: "250m", memory: "512Mi" }, limits: { cpu: "1", memory: "1Gi" } } },
      { name: "litestream", resources: { limits: { memory: "128Mi" } } },
    ],
  } as KubeObject["spec"],
};
const NODE: KubeObject = {
  apiVersion: "v1",
  kind: "Node",
  metadata: { name: "k3s-w-2" },
  status: {
    capacity: { cpu: "8", memory: "32Gi" },
    allocatable: { cpu: "7800m", memory: "31Gi" },
    conditions: [
      { type: "Ready", status: "True", message: "kubelet is posting ready status" },
      { type: "MemoryPressure", status: "False", message: "kubelet has sufficient memory available" },
      { type: "DiskPressure", status: "True", message: "kubelet has disk pressure" },
      { type: "PIDPressure", status: "False", message: "kubelet has sufficient PID available" },
    ],
  } as KubeObject["status"],
};
const HPA: KubeObject = {
  apiVersion: "autoscaling/v2",
  kind: "HorizontalPodAutoscaler",
  metadata: { name: "authentik-server", namespace: "apps" },
  spec: {
    minReplicas: 1,
    maxReplicas: 4,
    metrics: [
      { type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: 70 } } },
      { type: "Resource", resource: { name: "memory", target: { type: "Utilization", averageUtilization: 80 } } },
    ],
  } as KubeObject["spec"],
};

const meta = {
  title: "Organisms/MetricsHistory",
  component: MetricsHistory,
  args: { source: "kube-prometheus-stack at monitoring/prometheus-operated", panels: historyPanels(POD, answering) },
} satisfies Meta<typeof MetricsHistory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A pod: memory per container with its limits and OOM kills, CPU, and network. */
export const Pod: Story = {
  play: async ({ canvas }) => {
    const memory = await canvas.findByRole("img", { name: /^Memory, per container/ });
    await expect(memory.querySelectorAll("title")).not.toHaveLength(0);
    await expect(canvas.getByText("limit open-webui 1Gi")).toBeInTheDocument();
    await expect(canvas.getByText("request open-webui 512Mi")).toBeInTheDocument();
    await expect(await canvas.findByRole("img", { name: /^CPU, per container/ })).toBeVisible();
    await expect(await canvas.findByRole("img", { name: /^Network/ })).toBeVisible();
    await expect(canvas.getByRole("radio", { name: "1h" })).toBeChecked();
  },
};

/** The rollouts of the workload are marked on every chart; the ones before the range are not. */
export const RolloutMarks: Story = {
  args: {
    rollouts: async () => {
      const now = Math.floor(Date.now() / 1000);
      return [
        { revision: 40, at: now - 86400 },
        { revision: 41, at: now - 1200 },
      ];
    },
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByText("revision 41")).toHaveLength(3));
    await expect(canvas.queryByText("revision 40")).toBeNull();
  },
};

/** Another range asks every panel again, for that range. */
export const SevenDays: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("radio", { name: "7d" }));
    await waitFor(() => expect(canvas.getAllByText("-7d")).toHaveLength(3));
  },
};

/** A custom range asks for a start and an end. */
export const Custom: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("radio", { name: "Custom..." }));
    const form = canvas.getByRole("form", { name: "Custom range" });
    await expect(form).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Show" }));
    await expect(await canvas.findByRole("img", { name: /^Network/ })).toBeVisible();
  },
};

/** A node: memory against allocatable and eviction, CPU, disk, network, pressure and its top pods. */
export const Node: Story = {
  args: {
    panels: historyPanels(NODE, answering, { "memory.available": "500Mi", "nodefs.available": "2Gi" }),
    pods: topPods(answering),
    children: <Pressure conditions={NODE.status?.conditions} />,
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("eviction 31.5Gi")).toBeInTheDocument();
    await expect(canvas.getByText("allocatable 31Gi")).toBeInTheDocument();
    await expect(await canvas.findByText("eviction below 2Gi")).toBeInTheDocument();
    await expect(canvas.getByRole("row", { name: /DiskPressure True/ })).toBeVisible();
    const pods = await canvas.findByRole("table", { name: "Top pods" });
    await expect(pods.querySelector("tbody tr")).toHaveTextContent("monitoring/prometheus-0-1.4Gi");
    await expect(pods).toHaveTextContent("loki-034m540Mi");
  },
};

/** An autoscaler: replicas between its bounds, and utilization against each target. */
export const Hpa: Story = {
  args: { panels: historyPanels(HPA, answering) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("max 4")).toBeInTheDocument();
    await expect(await canvas.findByText("target cpu 70%")).toBeInTheDocument();
    await expect(canvas.getByText("target memory 80%")).toBeInTheDocument();
  },
};

/** With the live view, the range bar offers Live, which shows it in place of the charts. */
export const WithLive: Story = {
  args: { live: <p>Live values</p> },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("radio", { name: "Live" }));
    await expect(canvas.getByText("Live values")).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Network" })).toBeNull();
  },
};

const PROBE: Probe = {
  id: "kube-prometheus",
  name: "kube-prometheus-stack, VictoriaMetrics k8s-stack",
  found: 20,
  total: 21,
  queries: [
    { panel: "node-memory", label: "Node memory", promql: "a{}", missing: [] },
    { panel: "node-cpu", label: "Node CPU", promql: "b{}", missing: [] },
    { panel: "node-disk-available", label: "Node disk", promql: "c{}", missing: ["node_filesystem_avail_bytes"] },
    { panel: "node-network-receive", label: "Node network in", promql: "d{}", missing: [] },
    { panel: "node-network-transmit", label: "Node network out", promql: "e{}", missing: [] },
  ],
};
const failing =
  (message: string, overridden: boolean): Run =>
  () =>
    Promise.reject(queryProblem(message, overridden, SOURCE, "work-prod", "work-prod"));

/** Each panel that cannot draw says why and how to fix it, never an empty chart. */
export const Degraded: Story = {
  args: {
    panels: historyPanels(
      NODE,
      packQueries(PROBE, { "node-cpu": "sum(rate(x[5m])" }, "work-prod", (promql, overridden) =>
        promql.startsWith("a")
          ? failing('services "prometheus-operated:9090" is forbidden: User "dev" cannot get resource "services/proxy"', overridden)
          : promql.startsWith("sum")
            ? failing("bad_data: 1:16: parse error: unclosed left parenthesis", overridden)
            : () => Promise.resolve([] as Series[]),
      ),
    ),
    pods: topPods(packQueries(PROBE, {}, "work-prod", () => ANSWERS["node-cpu"])),
    onSettings: fn(),
  },
  play: async ({ canvas, args }) => {
    // A panel queries once it scrolls into view.
    const shows = async (name: string, text: string) => {
      (await canvas.findByRole("region", { name })).scrollIntoView();
      await waitFor(() => expect(canvas.getByRole("region", { name })).toHaveTextContent(text));
    };
    await shows("Memory used", "You cannot reach the sourceYour role cannot get services/proxy in monitoring");
    await shows("CPU used", "The query failedbad_data: 1:16: parse error: unclosed left parenthesis The query is your override of the pack");
    await shows("Disk free, fullest filesystem", "Metric not foundnode_filesystem_avail_bytes is not in this source");
    await shows("Network", "No data in this range");
    await shows("Top pods", "No query for this panel");
    // Each problem offers its fixes: the section of the settings that fixes it, or the access to ask for.
    const memory = within(canvas.getByRole("region", { name: "Memory used" }));
    await userEvent.click(memory.getByRole("button", { name: "Use a direct URL" }));
    await expect(args.onSettings).toHaveBeenCalledWith("metrics");
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(memory.getByRole("button", { name: "Copy access request" }));
    await expect(write).toHaveBeenCalledWith(expect.stringContaining("Please grant me get on services/prometheus-operated/proxy in monitoring"));
    await expect(await memory.findByRole("status")).toHaveTextContent("Access request copied");
    await userEvent.click(within(canvas.getByRole("region", { name: "CPU used" })).getByRole("button", { name: "Edit query" }));
    await expect(args.onSettings).toHaveBeenLastCalledWith("packs");
    await expect(within(canvas.getByRole("region", { name: "Disk free, fullest filesystem" })).getByRole("button", { name: "Edit query" })).toBeVisible();
  },
};

/** A query that does not answer in time is cancelled, with a shorter range to try. */
export const TimedOut: Story = {
  args: { panels: historyPanels(POD, () => () => new Promise<Series[]>(() => {})), initialRange: { last: 7 * 24 * 3600 } },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole("region", { name: "Memory, per container" })).toHaveTextContent(`Query cancelled after ${TIMEOUT_MS / 1000} s`), {
      timeout: TIMEOUT_MS + 3000,
    });
    await userEvent.click(canvas.getAllByRole("button", { name: "Try 24h" })[0]);
    await expect(canvas.getByRole("radio", { name: "24h" })).toBeChecked();
  },
};

/** Without a PromQL source, a pod or a node keeps its live values, then offers to set one up; an HPA has nothing to show. */
const setUp = fn();

export const NoSource: Story = {
  render: () => (
    <>
      <ProblemCard
        title="History"
        problem={noSource("work-prod", true)}
        action={
          <Button size="sm" onClick={setUp}>
            Set up metrics for work-prod
          </Button>
        }
      />
      <ProblemCard title="HPA history" problem={noSource("work-prod", false)} />
    </>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Connect a PromQL source for history")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Set up metrics for work-prod" }));
    await expect(setUp).toHaveBeenCalled();
    await expect(canvas.getAllByText(/Connect one in Settings > Clusters > work-prod > Metrics/)).toHaveLength(2);
  },
};
