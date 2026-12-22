import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { Column, Counts, Entry, Group, Health, Row } from "../../../table";
import { ResourceList } from "./ResourceList";

// Sample data: the server's Table columns for pods, and rows as Rust sends them, problems first.
const COLUMNS: Column[] = [
  { name: "Name", type: "string", format: "name", priority: 0 },
  { name: "Ready", type: "string", format: "", priority: 0 },
  { name: "Status", type: "string", format: "", priority: 0 },
  { name: "Restarts", type: "string", format: "", priority: 0 },
  { name: "Age", type: "string", format: "", priority: 0 },
  { name: "IP", type: "string", format: "", priority: 1 },
];

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const pod = (namespace: string, name: string, ready: string, status: string, restarts: string, minutes: number, health: Health): Row => ({
  key: `${namespace}/${name}`,
  namespace,
  name,
  created: ago(minutes),
  cells: [name, ready, status, restarts, "", "10.42.0.7"],
  health,
  managedBy: namespace === "argocd" ? "StatefulSet" : "ReplicaSet",
});

const PODS: Row[] = [
  pod("apps", "open-webui-6c8d9b7f4-q7m2x", "1/2", "CrashLoopBackOff", "14 (2m ago)", 3 * 1440, { status: "fail", problem: true }),
  pod("apps", "plex-transcode-5f7b8c9d6-hx4lp", "0/1", "Pending", "0", 6, { status: "pend", problem: true }),
  pod("apps", "paperless-ngx-7d9f6c5b8-2wq9z", "1/1", "Terminating", "0", 12 * 1440, { status: "term", problem: false }),
  pod("argocd", "argocd-application-controller-0", "1/1", "Running", "0", 9 * 1440, { status: "ok", problem: false }),
  pod("monitoring", "grafana-6b7c8d9f5-h2j4k", "3/3", "Running", "0", 14 * 1440, { status: "ok", problem: false }),
];

const meta = {
  title: "Organisms/ResourceList",
  component: ResourceList,
  args: {
    label: "Pods",
    cluster: "homelab",
    columns: COLUMNS,
    rows: PODS,
    offset: 0,
    total: PODS.length,
    count: PODS.length,
    all: PODS.length,
    sort: { column: "Status" },
    onSort: fn(),
    filter: {},
    onFilter: fn(),
    onSearch: fn(),
    onSelect: fn(),
    onRange: fn(),
    counts: { statuses: { fail: 1, pend: 1, term: 1, ok: 2 }, problems: 2, managers: { ReplicaSet: 4, StatefulSet: 1 }, values: {} },
  },
  render: function Render(args) {
    const [sort, setSort] = useState(args.sort);
    const [filter, setFilter] = useState(args.filter);
    const [selected, setSelected] = useState(args.selectedKey);
    return (
      <ResourceList
        {...args}
        sort={sort}
        onSort={(next) => {
          setSort(next);
          args.onSort(next);
        }}
        filter={filter}
        onFilter={(next) => {
          setFilter(next);
          args.onFilter(next);
        }}
        selectedKey={selected}
        onSelect={(key) => {
          setSelected(key);
          args.onSelect(key);
        }}
      />
    );
  },
  decorators: [(Story) => <div style={{ height: 360 }}>{Story()}</div>],
} satisfies Meta<typeof ResourceList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    const grid = canvas.getByRole("grid", { name: "Pods" });
    await expect(grid).toHaveAttribute("aria-rowcount", "6");
    await expect(canvas.getByRole("columnheader", { name: /Status/ })).toHaveAttribute("aria-sort", "ascending");
    // The server's priority 1 columns are the `-o wide` ones, left out; the namespace joins after the name.
    await expect(canvas.queryByRole("columnheader", { name: "IP" })).toBeNull();
    await expect(canvas.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Status ↑",
      "Name",
      "Namespace",
      "Ready",
      "Restarts",
      "Managed by",
      "Age",
    ]);
    await expect(canvas.getByRole("row", { name: /plex-transcode/ })).toHaveTextContent("6m");
    // The status colour is the health Rust evaluated, not a reading of the cell.
    await expect(canvas.getByRole("row", { name: /open-webui/ }).querySelector(".status")?.getAttribute("style")).toContain("var(--fail)");
    await expect(canvas.getByText("5 Pods")).toBeVisible();
    await expect(canvas.getByRole("row", { name: /argocd-application-controller/ })).toHaveTextContent("StatefulSet");
  },
};

const workload = (name: string, ready: string, health: Health): Row => ({ ...pod("shop", name, ready, "", "", 40 * 1440, health), cells: [name, ready, 2, ""] });

/** Workloads and the pods that run but are not ready show the label of their health: the server gives them no such Status. */
export const WorkloadStatus: Story = {
  args: {
    label: "Deployments",
    columns: [COLUMNS[0], COLUMNS[1], { name: "Up-to-date", type: "integer", format: "", priority: 0 }, COLUMNS[4], COLUMNS[2]],
    rows: [
      workload("checkout-worker", "0/2", { status: "fail", problem: true, label: "Failing" }),
      workload("zigbee2mqtt", "1/2", { status: "pend", problem: true, label: "Not ready" }),
      workload("api", "2/3", { status: "pend", problem: false, label: "Rolling out" }),
      workload("web", "3/3", { status: "ok", problem: false, label: "Available" }),
      workload("batch", "0/0", { status: "ok", problem: false, label: "Scaled to 0" }),
    ],
    counts: { statuses: { fail: 1, pend: 2, ok: 2 }, problems: 2, managers: { "": 5 }, values: {} },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /^Problems/ })).toHaveTextContent("Problems 2");
    const status = (name: RegExp) => canvas.getByRole("row", { name }).querySelector<HTMLElement>(".status")!;
    await expect(status(/checkout-worker/)).toHaveTextContent("Failing");
    await expect(status(/checkout-worker/).getAttribute("style")).toContain("var(--fail)");
    await expect(status(/zigbee2mqtt/)).toHaveTextContent("Not ready");
    await expect(status(/zigbee2mqtt/).getAttribute("style")).toContain("var(--pend)");
    await expect(status(/batch/)).toHaveTextContent("Scaled to 0");
  },
};

/** On the rows, / goes to the filter; Esc back on the rows closes the detail and clears the filter. */
export const FilterKeys: Story = {
  args: { onClose: fn() },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("row", { name: /plex-transcode/ }));
    await userEvent.keyboard("/");
    const filter = canvas.getByRole("searchbox", { name: "Filter Pods" });
    await expect(filter).toHaveFocus();
    await userEvent.keyboard("plex");
    await expect(filter).toHaveValue("plex");
    // Typed in the filter, the letters do not move the rows.
    await userEvent.click(canvas.getByRole("row", { name: /plex-transcode/ }));
    await userEvent.keyboard("{Escape}");
    await expect(args.onClose).toHaveBeenCalled();
    await expect(filter).toHaveValue("");
  },
};

/** The Managed by chips offer the kinds of all the rows with their counts, None for the rows without one; Rust filters. */
export const ManagedByFilter: Story = {
  args: {
    label: "Secrets",
    counts: { statuses: {}, problems: 0, managers: { ExternalSecret: 9, Certificate: 22, SealedSecret: 2, Helm: 6, "": 25 }, values: {} },
    all: 64,
  },
  play: async ({ canvas, args }) => {
    const chips = within(canvas.getByRole("group", { name: "Managed by" }));
    await expect(chips.getAllByRole("button").map((chip) => chip.textContent)).toEqual([
      "All 64",
      "ExternalSecret 9",
      "Certificate 22",
      "SealedSecret 2",
      "Helm 6",
      "None 25",
    ]);
    await userEvent.click(chips.getByRole("button", { name: /^Certificate/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ managedBy: "Certificate" });
    await userEvent.click(chips.getByRole("button", { name: /^None/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ managedBy: "" });
    await userEvent.click(chips.getByRole("button", { name: /^All/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ managedBy: undefined });
  },
};

/** A chip per health with its count, which Rust keeps as rows change; the filter box's `status:` term names the same. */
export const StatusChips: Story = {
  args: { counts: { statuses: { fail: 1, pend: 1, term: 1, unk: 1, ok: 60 }, problems: 3, managers: {}, values: {} }, all: 64, count: 64 },
  play: async ({ canvas, args }) => {
    const chips = within(canvas.getByRole("group", { name: "Status" }));
    await expect(chips.getAllByRole("button").map((chip) => chip.textContent)).toEqual([
      "All 64",
      "Problems 3",
      "Failing 1",
      "Pending 1",
      "Terminating 1",
      "Unknown 1",
    ]);
    await expect(canvas.getByText("64 Pods")).toBeVisible();
    await userEvent.click(chips.getByRole("button", { name: /^Terminating/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ problems: false, status: "term" });
    await expect(chips.getByRole("button", { name: /^Terminating/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(chips.getByRole("button", { name: /^All/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ problems: false, status: undefined });
  },
};

/** The first list of a big cluster pages in: how far it got, and that sorting and counts cover the loaded rows. */
export const Paging: Story = {
  args: { all: 1200, count: 1200, remaining: 3800 },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Loading 1,200 / ~5,000")).toBeVisible();
    await expect(canvas.getByText("Sorting and status counts cover the 1,200 Pods loaded so far.")).toBeVisible();
  },
};

const group = (name: string, kind: string, rows: number, statuses: Group["statuses"], expanded = false): Entry => ({
  group: { key: `apps/${kind}/${name}`, namespace: "apps", kind, name, rows, problems: statuses.fail ?? 0, statuses, expanded },
});

// Grouped as Rust sends it: each group in the order of its first row, problems first, and the rows of the expanded one.
const GROUPED: Entry[] = [
  group("open-webui-6c8d9b7f4", "ReplicaSet", 400, { fail: 2, pend: 3, ok: 395 }, true),
  PODS[0],
  PODS[1],
  group("thumbnails-20261115", "Job", 288, { fail: 12, ok: 276 }),
  group("queue", "StatefulSet", 3, { ok: 3 }),
  group("", "", 1, { ok: 1 }),
];

/** Pods by owner, with the completed ones hidden: a group row expands or collapses on click or Enter. */
export const Grouped: Story = {
  args: { rows: GROUPED, total: GROUPED.length, count: 692, hidden: 312, hideToggle: "Hide completed", grouped: true, onGrouped: fn(), filter: { hideCompleted: true } },
  play: async ({ canvas, args }) => {
    const web = canvas.getByRole("row", { name: /ReplicaSet open-webui/ });
    await expect(web).toHaveAttribute("aria-expanded", "true");
    await expect(web).toHaveTextContent("400 pods");
    await expect(web).toHaveTextContent("2 failed");
    await expect(canvas.getByRole("row", { name: /No owner/ })).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.getByText("692 Pods")).toBeVisible();

    await userEvent.click(canvas.getByRole("row", { name: /Job thumbnails/ }));
    await expect(args.onSelect).toHaveBeenLastCalledWith("apps/Job/thumbnails-20261115");
    canvas.getByRole("row", { name: /StatefulSet queue/ }).focus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenLastCalledWith("apps/StatefulSet/queue");

    await expect(canvas.getByRole("radio", { name: "By owner" })).toBeChecked();
    await userEvent.click(canvas.getByRole("radio", { name: "Flat" }));
    await expect(args.onGrouped).toHaveBeenLastCalledWith(false);
    const hide = canvas.getByRole("button", { name: /Hide completed/ });
    await expect(hide).toHaveAttribute("aria-pressed", "true");
    await expect(hide).toHaveTextContent("312 hidden");
    await userEvent.click(hide);
    await expect(args.onFilter).toHaveBeenLastCalledWith({ hideCompleted: false });
  },
};

/** The same pods flat: the pod list offers grouping and hiding without using them. */
export const PodsFlat: Story = {
  args: { grouped: false, onGrouped: fn(), hideToggle: "Hide completed", filter: { hideCompleted: true }, hidden: 3 },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("radio", { name: "Flat" })).toBeChecked();
    await expect(canvas.queryAllByRole("row", { expanded: true })).toHaveLength(0);
    await userEvent.click(canvas.getByRole("radio", { name: "By owner" }));
    await expect(args.onGrouped).toHaveBeenLastCalledWith(true);
  },
};

const MI = 2 ** 20;
const USED: Row[] = [
  { ...PODS[0], usage: { cpu: 0.012, memory: 498 * MI }, limits: { cpu: 0.5, memory: 512 * MI } },
  { ...PODS[1], limits: { cpu: 1, memory: 1024 * MI } },
  { ...PODS[2], usage: { cpu: 0.41, memory: 120 * MI }, limits: { cpu: 0.5, memory: null } },
  { ...PODS[3], usage: { cpu: 0.18, memory: 610 * MI }, limits: { cpu: null, memory: null } },
  { ...PODS[4], usage: { cpu: 0.08, memory: 300 * MI }, limits: { cpu: 1, memory: 1024 * MI } },
];

/** CPU and memory against the limit: amber from 80 %, red from 95 %, a dashed bar without a limit, a dash without metrics. */
export const WithMetrics: Story = {
  args: { rows: USED, metrics: true },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("columnheader").map((th) => th.textContent)).toContain("CPU");
    const webui = canvas.getByRole("row", { name: /open-webui/ });
    await expect(webui.querySelector(".usage.hot")).toHaveTextContent("498Mi97%");
    await expect(webui).toHaveTextContent("12m2%");
    await expect(canvas.getByRole("row", { name: /paperless/ }).querySelector(".usage.warn")).toHaveTextContent("410m82%");
    await expect(canvas.getByRole("row", { name: /argocd/ }).querySelectorAll(".nolimit")).toHaveLength(2);
    await expect(canvas.getByRole("row", { name: /plex-transcode/ }).querySelectorAll(".usage.none")).toHaveLength(2);
  },
};

/** A cluster without the metrics API: every pod shows a dash. */
export const WithoutMetrics: Story = {
  args: { metrics: true },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("columnheader").map((th) => th.textContent)).toContain("Memory");
    await expect(canvas.getByRole("grid").querySelectorAll(".usage.none")).toHaveLength(PODS.length * 2);
  },
};

export const Loading: Story = {
  args: { columns: [], rows: [], total: 0, count: 0, loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("grid")).toHaveAttribute("aria-busy", "true");
    await expect(canvas.getByText(/^Listing\.\.\. \d+\.\d s$/)).toBeVisible();
  },
};

export const Empty: Story = {
  args: { rows: [], total: 0, count: 0 },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No Pods in this cluster.")).toBeVisible();
  },
};

/** The filter matched nothing: where it ran, and the ways out. */
export const NoResults: Story = {
  args: { rows: [], total: 0, count: 0, all: 64, filter: { text: "name:grafana-old" } },
  play: async ({ canvas, args }) => {
    const box = canvas.getByRole("searchbox", { name: "Filter Pods" });
    await expect(box).toHaveValue("name:grafana-old");
    await expect(box).toHaveAttribute("placeholder", "Filter by name, label or node");
    await expect(canvas.getByRole("heading", { name: "No Pods match name:grafana-old" })).toBeVisible();
    await expect(canvas.getByText("The filter ran on 64 Pods in all namespaces of homelab.")).toBeVisible();
    await expect(canvas.getByText("0 of 64 Pods")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /Search all clusters/ }));
    await expect(args.onSearch).toHaveBeenCalledWith("name:grafana-old");
    await userEvent.type(box, "{Escape}");
    await expect(args.onFilter).toHaveBeenLastCalledWith({});
    await expect(box).toHaveValue("");
    await expect(box).toHaveFocus();
    await expect(canvas.getByText("No Pods in this cluster.")).toBeVisible();
  },
};

/** The Clear filter button also drops the chips, and the namespace of the context bar names the scope. */
export const NoResultsInNamespace: Story = {
  args: { rows: [], total: 0, count: 0, all: 12, namespace: "apps", filter: { problems: true } },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "No Pods match the filters" })).toBeVisible();
    await expect(canvas.getByText("The filter ran on 12 Pods in apps of homelab.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Search all clusters/ })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /Clear filter/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({});
  },
};

/** A kind a new cluster often has none of says what it is for. */
export const FirstUse: Story = {
  args: { label: "NetworkPolicies", kind: "networking.k8s.io/NetworkPolicy", columns: [COLUMNS[0]], rows: [], total: 0, count: 0, all: 0 },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No NetworkPolicies yet" })).toBeVisible();
    await expect(canvas.getByText(/every pod can reach every other pod/)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Kubernetes docs" })).toHaveAttribute(
      "href",
      "https://kubernetes.io/docs/concepts/services-networking/network-policies/",
    );
  },
};

export const WithError: Story = {
  args: { columns: [], rows: [], total: 0, count: 0, error: 'pods is forbidden: User "dev" cannot list resource "pods" at the cluster scope' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("forbidden");
  },
};

/** A watch failure after the rows arrived keeps them on screen. */
export const ErrorAfterRows: Story = {
  args: { error: "the API server did not answer in 10 s" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("did not answer");
    await expect(canvas.getByRole("row", { name: /grafana/ })).toBeVisible();
  },
};

export const Filters: Story = {
  args: { labelError: 'unexpected "(" in the label selector' },
  play: async ({ canvas, args }) => {
    const box = canvas.getByRole("searchbox", { name: "Filter Pods" });
    await userEvent.type(box, "label:app=web");
    await expect(args.onFilter).toHaveBeenLastCalledWith({ text: "label:app=web" });
    await userEvent.click(canvas.getByRole("button", { name: /^Problems/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ text: "label:app=web", problems: true, status: undefined });
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await expect(box).toHaveAccessibleDescription('unexpected "(" in the label selector');
  },
};

export const Sorting: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Name" }));
    await expect(args.onSort).toHaveBeenLastCalledWith({ column: "Name", descending: false });
    await userEvent.click(canvas.getByRole("button", { name: "Name" }));
    await expect(args.onSort).toHaveBeenLastCalledWith({ column: "Name", descending: true });
    await expect(canvas.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "descending");
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Sort by" }), "Status, problems first");
    await expect(args.onSort).toHaveBeenLastCalledWith({ column: "Status", descending: false });
  },
};

export const Keyboard: Story = {
  play: async ({ canvas, args }) => {
    canvas.getByRole("row", { name: /open-webui/ }).focus();
    await userEvent.keyboard("{ArrowDown}");
    const pending = canvas.getByRole("row", { name: /plex-transcode/ });
    await expect(pending).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("apps/plex-transcode-5f7b8c9d6-hx4lp");
    await expect(pending).toHaveAttribute("aria-selected", "true");
  },
};

const MANY = Array.from({ length: 60 }, (_, i) => pod("load", `worker-${String(i).padStart(4, "0")}`, "1/1", "Running", "0", i, { status: "ok", problem: false }));

/** 5,000 pods: only the window Rust sent is rendered, and spacers stand in for the rest. */
export const ManyRows: Story = {
  args: { rows: MANY, total: 5000, count: 5000, sort: { column: "Name" } },
  play: async ({ canvas, canvasElement, args }) => {
    await expect(args.onRange).toHaveBeenCalledWith(0, expect.any(Number));
    await expect(canvas.getAllByRole("row")).toHaveLength(61);
    const row = canvas.getByRole("row", { name: /worker-0001/ });
    // The spacers assume this height.
    await expect(row.getBoundingClientRect().height).toBe(28);
    const scroller = canvasElement.querySelector<HTMLElement>("[data-region=list]")!;
    await expect(scroller.scrollHeight).toBeGreaterThan(5000 * 28);
    scroller.scrollTop = 2000 * 28;
    await waitFor(() => expect(args.onRange).toHaveBeenLastCalledWith(1980, expect.any(Number)));
  },
};

// The server's Table columns for events; Rust sends when each one last happened and the object it is about.
const EVENT_COLUMNS: Column[] = ["Last Seen", "Type", "Reason", "Object", "Message"].map((name) => ({ name, type: "string", format: "", priority: 0 }));
const event = (name: string, type: string, reason: string, object: string, message: string, minutes: number): Row => ({
  key: name,
  namespace: "apps",
  name,
  created: ago(60),
  cells: ["1h", type, reason, object, message],
  health: { status: "ok", problem: false },
  managedBy: "",
  lastSeen: ago(minutes),
  involved: { apiVersion: "v1", kind: "Pod", namespace: "apps", name: object.split("/")[1] },
});
const EVENTS: Row[] = [
  event("open-webui.1", "Warning", "BackOff", "pod/open-webui-6c8d9b7f4-q7m2x", "Back-off restarting failed container open-webui", 2),
  event("paperless.1", "Normal", "Killing", "pod/paperless-ngx-7d9f6c5b8-2wq9z", "Stopping container paperless-ngx", 12),
];

const EVENT_COUNTS: Counts = { statuses: { ok: 2 }, problems: 0, managers: {}, values: { Normal: 1, Warning: 1 }, received: 10 };

/** Events, newest first: chips per Type with their counts, and Last Seen rendered from when each one last happened. */
export const Events: Story = {
  args: { label: "Events", columns: EVENT_COLUMNS, rows: EVENTS, total: EVENTS.length, all: EVENTS.length, sort: { column: "Last Seen" }, facet: "Type", counts: EVENT_COUNTS },
  play: async ({ canvas, args }) => {
    await expect(canvas.getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["Namespace", "Last Seen ↑", "Type", "Reason", "Object", "Message", "Managed by"]);
    await expect(canvas.getByRole("row", { name: /open-webui/ })).toHaveTextContent("2m");
    await expect(canvas.queryByRole("button", { name: /^Problems/ })).toBeNull();
    const chips = within(canvas.getByRole("group", { name: "Type" }));
    await expect(chips.getAllByRole("button").map((chip) => chip.textContent)).toEqual(["All 2", "Normal 1", "Warning 1"]);
    await userEvent.click(chips.getByRole("button", { name: /^Warning/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ column: { name: "Type", values: ["Warning"] } });
    await expect(chips.getByRole("button", { name: /^Warning/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(chips.getByRole("button", { name: /^All/ }));
    await expect(args.onFilter).toHaveBeenLastCalledWith({ column: undefined });
  },
};

const MANY_EVENTS = Array.from({ length: 40 }, (_, i) =>
  event(`web.${i}`, "Warning", "BackOff", `pod/web-${i}`, "Back-off restarting failed container web", i + 1),
);

/** Read below the top, the events hold still: the new ones are counted until the user shows them. */
export const EventsHold: Story = {
  args: { ...Events.args, rows: MANY_EVENTS, total: MANY_EVENTS.length, all: MANY_EVENTS.length, onHold: fn() },
  render: function Held(args) {
    const [received, setReceived] = useState(10);
    return (
      <ResourceList
        {...args}
        counts={{ ...EVENT_COUNTS, received }}
        onHold={(held) => {
          args.onHold?.(held);
          // Three events arrive while the list holds.
          if (held) setReceived(13);
        }}
      />
    );
  },
  play: async ({ canvas, canvasElement, args }) => {
    await expect(canvas.queryByRole("status")).toBeNull();
    const scroller = canvasElement.querySelector<HTMLElement>("[data-region=list]")!;
    scroller.scrollTop = 5 * 28;
    await waitFor(() => expect(args.onHold).toHaveBeenLastCalledWith(true));
    await expect(await canvas.findByRole("status")).toHaveTextContent("3 new events arrived while you were reading.");
    await userEvent.click(canvas.getByRole("button", { name: "Show new events" }));
    await waitFor(() => expect(args.onHold).toHaveBeenLastCalledWith(false));
    await expect(scroller.scrollTop).toBe(0);
    await expect(canvas.queryByRole("status")).toBeNull();
  },
};

