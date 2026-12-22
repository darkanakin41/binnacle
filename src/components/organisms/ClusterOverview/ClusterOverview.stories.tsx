import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import type { Concern, Overview } from "../../../overview";
import { ClusterOverview } from "./ClusterOverview";

// Sample data: a homelab cluster as `cluster_overview` returns it, with a CPU throttling warning from its PromQL source.
const MI = 2 ** 20;
const GI = 2 ** 30;
const concern = (extra: Partial<Concern> & Pick<Concern, "title" | "name">): Concern => ({
  status: "pend",
  group: "",
  kind: "Pod",
  namespace: "apps",
  cause: "",
  scope: "",
  next: "",
  reason: null,
  pod: null,
  fromMetrics: false,
  ...extra,
});
const UNHEALTHY: Concern[] = [
  concern({
    status: "fail",
    title: "open-webui is out of memory",
    group: "apps",
    kind: "Deployment",
    name: "open-webui",
    cause: "Container open-webui reached its 256Mi memory limit (OOMKilled).",
    scope: "2 of 2 pods, 14 restarts",
    next: "Raise its memory limit, or find what uses the memory.",
    reason: "memory",
    pod: "open-webui-6c8d9b7f4-q7m2x",
  }),
  concern({
    status: "fail",
    title: "image-resizer cannot find its image",
    group: "apps",
    kind: "Deployment",
    name: "image-resizer",
    cause: "The registry has no image registry.lan/image-resizer:2.4.0.",
    scope: "1 of 1 pod",
    next: "Check the image name and tag, and the pull secret of the pod.",
    reason: "image",
    pod: "image-resizer-6c4b9d7f8-2gbhh",
  }),
  concern({
    status: "fail",
    title: "Certificate forgejo-tls is late to renew",
    group: "cert-manager.io",
    kind: "Certificate",
    name: "forgejo-tls",
    cause: "Due on 2026-12-01, expires on 2026-12-31.",
    next: "Read the status of its CertificateRequest and challenges.",
  }),
  concern({
    status: "unk",
    title: "Node k3s-pi-1 is not ready",
    kind: "Node",
    namespace: "",
    name: "k3s-pi-1",
    cause: "Kubelet stopped posting node status.",
    next: "Check the kubelet and the network of the node.",
  }),
];
const WARNINGS: Concern[] = [
  concern({
    title: "authentik-worker is CPU-throttled",
    name: "authentik-worker-6f9b8c7d5-c8v2m",
    cause: "Throttled in 34% of its CPU periods over the last 5m.",
    scope: "3 pods",
    next: "Raise or remove its CPU limit: throttling slows it down without any restart to show it.",
    pod: "authentik-worker-6f9b8c7d5-c8v2m",
    fromMetrics: true,
  }),
  concern({
    title: "Node k3s-w-2 is close to memory pressure",
    kind: "Node",
    namespace: "",
    name: "k3s-w-2",
    cause: "88% of its 15.5Gi allocatable memory used, 1.9Gi left.",
    next: "Move pods off it or give it more memory before the kubelet evicts pods.",
    fromMetrics: true,
  }),
  concern({
    title: "loki is close to its memory limit",
    group: "apps",
    kind: "StatefulSet",
    namespace: "monitoring",
    name: "loki",
    cause: "Container loki uses 540Mi of its 600Mi limit (90%).",
    next: "Raise its memory limit, or find what keeps growing: at the limit it is OOM killed.",
    pod: "loki-0",
    fromMetrics: true,
  }),
];
const node = (name: string, cpu: number | null, memory: number | null, extra = {}) => ({
  name,
  controlPlane: false,
  ready: true,
  cpu: { used: cpu, requested: 1.8, allocatable: 4 },
  memory: { used: memory, requested: 6 * GI, allocatable: 15.5 * GI },
  ...extra,
});
const OVERVIEW: Overview = {
  concerns: [...UNHEALTHY.slice(0, 3), ...WARNINGS, UNHEALTHY[3]],
  healthy: 103,
  metrics: true,
  cpu: { used: 10.1, requested: 14.2, allocatable: 31.2 },
  memory: { used: 66.6 * GI, requested: 58 * GI, allocatable: 124 * GI },
  nodes: [
    node("k3s-cp-1", 0.9, 7.4 * GI, { controlPlane: true }),
    node("k3s-w-1", 2.4, 11.2 * GI),
    node("k3s-w-2", 1.8, 13.6 * GI),
    node("k3s-pi-1", null, null, { ready: false }),
  ],
  namespaces: [
    { name: "monitoring", cpu: 1.2, memory: 3.1 * GI },
    { name: "apps", cpu: 2.3, memory: 2.9 * GI },
    { name: "argocd", cpu: 0.3, memory: 1.0 * GI },
  ],
  workloads: [
    { name: "monitoring/sts/prometheus", cpu: 0.6, memory: 1.4 * GI },
    { name: "monitoring/sts/loki", cpu: 0.2, memory: 540 * MI },
    { name: "apps/deploy/authentik-server", cpu: 0.4, memory: 512 * MI },
  ],
  failures: [],
};

const meta = {
  title: "Organisms/ClusterOverview",
  component: ClusterOverview,
  args: { cluster: "homelab", overview: OVERVIEW, onRefresh: fn(), onOpen: fn() },
} satisfies Meta<typeof ClusterOverview>;

export default meta;
type Story = StoryObj<typeof meta>;

/** With the metrics API and a PromQL source: unhealthy objects and metric warnings, worst first, and the use. */
export const WithMetrics: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "7 things need attention" })).toBeVisible();
    await expect(canvas.getByText("4 unhealthy and 3 metric warnings · worst first")).toBeVisible();
    const rows = canvas.getAllByRole("listitem").filter((item) => item.closest('[aria-label="Needs attention"]'));
    // The pods of a workload are one entry, with the cause and how many it affects.
    await expect(rows[0]).toHaveTextContent("open-webui is out of memory");
    await expect(rows[0]).toHaveTextContent("Container open-webui reached its 256Mi memory limit (OOMKilled).");
    await expect(rows[0]).toHaveTextContent("2 of 2 pods, 14 restarts");
    await expect(canvas.getAllByText("from metrics")).toHaveLength(3);
    // Each concern offers its next actions, each a tab of the detail of the object, or of the pod that tells more.
    await userEvent.click(canvas.getByRole("button", { name: "Logs: Pod open-webui-6c8d9b7f4-q7m2x" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "", kind: "Pod", namespace: "apps", name: "open-webui-6c8d9b7f4-q7m2x" }, "logs");
    await userEvent.click(canvas.getByRole("button", { name: "Open: Deployment open-webui" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "apps", kind: "Deployment", namespace: "apps", name: "open-webui" }, "overview");
    await userEvent.click(canvas.getByRole("button", { name: "Edit limits: StatefulSet loki" }));
    await expect(args.onOpen).toHaveBeenCalledWith(expect.objectContaining({ name: "loki" }), "yaml");
    await userEvent.click(canvas.getByRole("button", { name: "Pods: Node k3s-w-2" }));
    await expect(args.onOpen).toHaveBeenCalledWith(expect.objectContaining({ name: "k3s-w-2" }), "pods");
    await expect(canvas.getByRole("button", { name: "Events: Certificate forgejo-tls" })).toBeVisible();
    await expect(canvas.getByRole("img", { name: "CPU: used 10.1, requested 14.2, allocatable 31.2 cores" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Workloads" })).toHaveTextContent("monitoring/sts/prometheus1.4Gi");
    await expect(canvas.getByRole("img", { name: "Memory: 88% of allocatable used" })).toBeVisible();
    await expect(canvas.getByText("Everything else is healthy: 103 objects checked.")).toBeVisible();
  },
};

/** Without the metrics API: the unhealthy objects and the requests still show; the use and the heaviest lists say why not. */
export const WithoutMetrics: Story = {
  args: {
    overview: {
      ...OVERVIEW,
      concerns: UNHEALTHY,
      metrics: false,
      cpu: { ...OVERVIEW.cpu, used: null },
      memory: { ...OVERVIEW.memory, used: null },
      nodes: OVERVIEW.nodes.map((one) => ({ ...one, cpu: { ...one.cpu, used: null }, memory: { ...one.memory, used: null } })),
      namespaces: [],
      workloads: [],
    },
    notes: ["CPU throttling needs a PromQL source: connect one in Settings > Clusters > homelab > Metrics."],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "4 things need attention" })).toBeVisible();
    await expect(canvas.queryByText("from metrics")).toBeNull();
    await expect(canvas.getByText(/requests only: no metrics API/)).toBeVisible();
    await expect(canvas.getByRole("img", { name: "CPU: requested 14.2, allocatable 31.2 cores" })).toBeVisible();
    await expect(canvas.getByText(/Needs the metrics API/)).toBeVisible();
    await expect(canvas.getByText(/CPU throttling needs a PromQL source/)).toBeVisible();
  },
};

/** Some lists failed: what could be read still shows, and nothing claims that the rest is healthy. */
export const PartlyRead: Story = {
  args: {
    overview: { ...OVERVIEW, concerns: [], healthy: 64, failures: ["Not checked: you may not list nodes."] },
    notes: ["Not checked: you may not list nodes."],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Nothing found, but some checks failed" })).toBeVisible();
    await expect(canvas.getByText("What was checked is healthy: 64 objects.")).toBeVisible();
    await expect(canvas.getByText("Not checked: you may not list nodes.")).toBeVisible();
    await expect(canvas.getByRole("img", { name: "CPU: used 10.1, requested 14.2, allocatable 31.2 cores" })).toBeVisible();
  },
};

/** A healthy cluster says so first, and leads to the problems of the others. */
export const Healthy: Story = {
  args: { overview: { ...OVERVIEW, concerns: [] }, onAllClusters: fn() },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Problems of all clusters" }));
    await expect(args.onAllClusters).toHaveBeenCalled();
    await expect(canvas.getByRole("heading", { name: "Nothing needs attention" })).toBeVisible();
    await expect(canvas.getByText("Everything is healthy: 103 objects checked.")).toBeVisible();
  },
};
