import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import App from "./App";
import type { Notice, Row, Window } from "./table";

// Sample data: one cluster with two pods and a Secret, answered as the Rust commands do.
const KINDS = [
  { group: "", kind: "Pod", plural: "pods", namespace: "", locked: false },
  { group: "", kind: "Secret", plural: "secrets", namespace: "", locked: false },
];
const COLUMNS = ["Name", "Status"].map((name) => ({ name, type: "string", format: "", priority: 0 }));
const row = (name: string): Row => ({
  key: `shop/${name}`,
  namespace: "shop",
  name,
  created: "2026-11-01T00:00:00Z",
  cells: [name, "Running"],
  health: { status: "ok", problem: false },
  managedBy: "",
});
const SNAPSHOT = { version: "v1.33.4", distribution: "k3s", nodesReady: 1, nodes: 1, latencyMs: 9, namespaces: 3, pods: 2, unhealthy: 0, problems: {}, metricsApi: true, argoCd: false, lastConnected: 0 };
const detailOf = ({ kind, namespace, name }: { kind: string; namespace: string; name: string }) => ({
  object: {
    apiVersion: "v1",
    kind,
    metadata: { name, namespace, uid: name, resourceVersion: "1", creationTimestamp: "2026-11-01T00:00:00Z" },
    ...(kind === "Pod" && { spec: { containers: [{ name: "app", image: "nginx" }] }, status: { phase: "Running" } }),
  },
  health: { status: "ok", problem: false },
  provenance: { managedBy: null, deployedBy: null, lastWrittenBy: null },
  events: [],
  children: null,
  nextRun: null,
  argoApplication: null,
  upstream: [],
  certificate: null,
  routes: [],
  nodeCapacity: null,
  volumeUsage: null,
});

let tables: Map<number, { kind: string; updates: Channel<Window | Notice> }>;
let rows: Record<string, Row[]>;
/** The verbs the user may not use. */
let denied: string[];
/** The answers of a second cluster, which only some stories have. */
let garage: (() => unknown) | undefined;
/** The snapshot of each cluster opened before, by context. */
let snapshots: Record<string, typeof SNAPSHOT>;
const windowOf = (kind: string): Window => {
  const all = rows[kind];
  return { total: all.length, offset: 0, count: all.length, all: all.length, hidden: 0, columns: COLUMNS, rows: all, counts: { statuses: { ok: all.length }, problems: 0, managers: {}, values: {} } };
};

const ANSWERS: Record<string, (args: any) => unknown> = {
  "plugin:app|version": () => "0.7.0",
  load_app_settings: () => ({ checkUpdates: false, lastSeenVersion: "0.7.0" }),
  load_favourites: () => [],
  load_cluster_settings: () => ({ homelab: { pinned: ["/Pod", "/Secret"] } }),
  list_clusters: () => ["homelab", ...(garage ? ["garage"] : [])].map((context) => ({ context, server: "https://10.0.0.1:6443", source: null, snapshot: snapshots[context] ?? null })),
  refused_kubeconfigs: () => [],
  connect_cluster: ({ context }) => (snapshots[context] = SNAPSHOT),
  probe_cluster: () => SNAPSHOT,
  cluster_status: () => ({ watches: 1, objects: 3, down: 0, latencyMs: 9 }),
  cluster_identity: () => ({ user: "admin", groups: [], impersonated: false }),
  cluster_overview: ({ context }) => (context === "garage" ? garage!() : new Promise(() => {})),
  sidebar_kinds: () => KINDS,
  sidebar_problems: () => ({ problems: {}, at: 0 }),
  can_i: ({ kind, verb }) => ({ allowed: !denied.includes(verb), reason: "", plural: `${kind.toLowerCase()}s` }),
  open_table: ({ kind, updates }) => {
    tables.set(tables.size + 1, { kind, updates });
    return tables.size;
  },
  table_window: ({ view }) => {
    const { kind, updates } = tables.get(view)!;
    updates.onmessage({ asked: true, ...windowOf(kind) });
  },
  resource_detail: detailOf,
  // The row leaves the list as the API server answers.
  delete_resource: ({ kind, name }) => {
    rows[kind] = rows[kind].filter((row) => row.name !== name);
    for (const table of tables.values()) if (table.kind === kind) table.updates.onmessage(windowOf(kind));
  },
  resource_relations: () => [],
  resource_schema: () => ({}),
};

const meta = {
  title: "Pages/App",
  component: App,
  // dockview names a pane after its tab, as the detail in it names itself.
  parameters: { layout: "fullscreen", a11y: { config: { rules: [{ id: "landmark-unique", enabled: false }] } } },
  beforeEach: () => {
    localStorage.clear();
    tables = new Map();
    denied = [];
    garage = undefined;
    snapshots = {};
    rows = { Pod: [row("api-7d9f8c6b5-xkuri"), row("web-5c9f7d6b4-ejtqn")], Secret: [row("db-password")] };
    mockIPC((command, args) => ANSWERS[command]?.(args) ?? null);
    return clearMocks;
  },
} satisfies Meta<typeof App>;
export default meta;
type Story = StoryObj<typeof meta>;
type Canvas = ReturnType<typeof within>;

const openCluster = async (canvas: Canvas) => userEvent.click(await canvas.findByRole("button", { name: "Connect" }));
const openKind = async (canvas: Canvas, name: string) => userEvent.click(await canvas.findByRole("button", { name }, { timeout: 5000 }));

/** The keyboard map covers the workspace and gives it back as it was: an edit keeps its draft and the focus. */
export const KeyboardMapKeepsTheEdit: Story = {
  play: async ({ canvas }) => {
    await openCluster(canvas);
    await openKind(canvas, "Pods");
    await userEvent.click(await canvas.findByRole("row", { name: /api-7d9f8c6b5-xkuri/ }));
    await userEvent.click(await canvas.findByRole("button", { name: /^Edit YAML/ }));
    const editor = await canvas.findByRole("textbox", { name: "YAML of Pod api-7d9f8c6b5-xkuri" }, { timeout: 10_000 });
    await userEvent.click(editor);
    await userEvent.keyboard("# a draft");
    await expect(editor).toHaveTextContent("# a draft");

    canvas.getByRole("button", { name: /^Review changes/ }).focus();
    await userEvent.keyboard("?");
    await expect(await canvas.findByRole("heading", { name: "Keyboard map" })).toHaveFocus();
    await expect(editor).not.toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(editor).toBeVisible());
    await expect(editor).toHaveTextContent("# a draft");
    await expect(canvas.getByRole("button", { name: /^Review changes/ })).toHaveFocus();
  },
};

const statusBar = (canvas: Canvas) => canvas.getByRole("contentinfo");
const focusRow = async (canvas: Canvas, name: RegExp) => (await canvas.findByRole("row", { name })).focus();

/** The status bar names the keys of the focused row, and l, s and e run the actions of its object from there. */
export const KeysOfTheFocusedRow: Story = {
  play: async ({ canvas }) => {
    await openCluster(canvas);
    await openKind(canvas, "Secrets");
    await focusRow(canvas, /db-password/);
    await waitFor(() => expect(statusBar(canvas)).toHaveTextContent("eEdit YAML"));
    await expect(statusBar(canvas)).not.toHaveTextContent("Shell");
    await expect(statusBar(canvas)).not.toHaveTextContent("Logs");
    await userEvent.keyboard("s");
    await expect(canvas.queryByRole("region", { name: "Secret db-password" })).toBeNull();

    await openKind(canvas, "Pods");
    await focusRow(canvas, /api-7d9f8c6b5-xkuri/);
    await waitFor(() => expect(statusBar(canvas)).toHaveTextContent("lLogssShelleEdit YAML"));
    await userEvent.keyboard("e");
    await expect(await canvas.findByRole("textbox", { name: "YAML of Pod api-7d9f8c6b5-xkuri" }, { timeout: 10_000 })).toHaveFocus();
    // An edit takes other keys than the detail.
    await waitFor(() => expect(statusBar(canvas)).toHaveTextContent("Ctrl" + "Enter" + "Review changes"));
    await expect(statusBar(canvas)).toHaveTextContent("EscClose");
    await expect(statusBar(canvas)).not.toHaveTextContent("Shell");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(statusBar(canvas)).toHaveTextContent("eEdit YAML"));
  },
};

/** What RBAC refuses has no hint, and its key runs nothing. */
export const KeysRbacRefuses: Story = {
  play: async ({ canvas }) => {
    denied = ["update"];
    await openCluster(canvas);
    await openKind(canvas, "Pods");
    await focusRow(canvas, /web-5c9f7d6b4-ejtqn/);
    await waitFor(() => expect(statusBar(canvas)).toHaveTextContent("lLogssShell"));
    await expect(statusBar(canvas)).not.toHaveTextContent("Edit YAML");
    await userEvent.keyboard("e");
    await expect(await canvas.findByRole("button", { name: "Edit YAML" })).toBeDisabled();
    await expect(canvas.queryByRole("textbox", { name: "YAML of Pod web-5c9f7d6b4-ejtqn" })).toBeNull();
  },
};

/** Opening a cluster or a kind leaves the focus on its rows, and a delete on the next one, so j and k go on. */
export const FocusFollowsWhatOpens: Story = {
  play: async ({ canvas }) => {
    rows.Pod.push(row("worker-0"));
    await openCluster(canvas);
    await openKind(canvas, "Secrets");
    await waitFor(() => expect(canvas.getByRole("row", { name: /db-password/ })).toHaveFocus());
    await openKind(canvas, "Pods");
    await waitFor(() => expect(canvas.getByRole("row", { name: /api-7d9f8c6b5-xkuri/ })).toHaveFocus());
    await userEvent.keyboard("j");
    const web = canvas.getByRole("row", { name: /web-5c9f7d6b4-ejtqn/ });
    await expect(web).toHaveFocus();

    // Home hides the workspace; opening the cluster again gives the focus back to the list.
    await userEvent.click(canvas.getByRole("tab", { name: "Home" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Open" }));
    await waitFor(() => expect(web).toHaveFocus());

    await userEvent.keyboard("{Enter}");
    await expect(web).toHaveFocus();
    await userEvent.click(await canvas.findByRole("button", { name: "Delete" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Delete pod" }));
    await canvas.findByText(/The list may still show it as Terminating/);
    await waitFor(() => expect(canvas.getByRole("row", { name: /worker-0/ })).toHaveFocus());
    await userEvent.keyboard("k");
    await expect(canvas.getByRole("row", { name: /api-7d9f8c6b5-xkuri/ })).toHaveFocus();
  },
};

const CAPACITY = { used: null, requested: 1, allocatable: 4 };
const BROKEN = {
  concerns: [{ status: "fail", title: "db is in a crash loop", group: "", kind: "Pod", namespace: "shop", name: "db", cause: "", scope: "", next: "", reason: null, pod: null, fromMetrics: false }],
  healthy: 3,
  metrics: false,
  cpu: CAPACITY,
  memory: CAPACITY,
  nodes: [],
  namespaces: [],
  workloads: [],
  failures: [],
};

/** The problems of every cluster in one list: a cluster that does not answer holds back no other, a failure names its cluster, and a problem opens on its own cluster. */
export const ProblemsOfAllClusters: Story = {
  beforeEach: () => {
    garage = () => BROKEN;
  },
  play: async ({ canvas }) => {
    await userEvent.click((await canvas.findAllByRole("button", { name: "Connect" }))[0]);
    await waitFor(() => expect(canvas.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "false"));
    await userEvent.click(canvas.getByRole("tab", { name: "Home" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(canvas.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "false"));
    await userEvent.click(canvas.getByRole("tab", { name: "homelab" }));
    // The Overview of homelab never answers here, so the palette opens the list.
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(await canvas.findByRole("combobox"), ">problems");
    await userEvent.keyboard("{Enter}");
    const fleet = (await canvas.findByRole("heading", { name: "Problems of all clusters" })).closest<HTMLElement>(".fleet")!;
    await expect(await within(fleet).findByText("db is in a crash loop")).toBeVisible();
    await expect(within(fleet).getByRole("status")).toHaveTextContent("1 problem on 1 of 2 clusters, reading 1");

    garage = () => {
      throw { kind: "failed", message: "no route to host" };
    };
    await userEvent.click(within(fleet).getByRole("button", { name: "Refresh" }));
    await expect(await within(fleet).findByRole("alert")).toHaveTextContent("Cannot read garageno route to host");
    await userEvent.click(within(fleet).getByRole("button", { name: "Open: Pod db on garage" }));
    await expect(await canvas.findByRole("tab", { name: "Pod db" })).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "garage" })).toHaveAttribute("aria-selected", "true");
  },
};

/** Home shows the problems the sidebar counted again since the cluster connected. */
export const HomeShowsTheLastCount: Story = {
  play: async ({ canvas }) => {
    await openCluster(canvas);
    await waitFor(() => expect(canvas.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "false"));
    snapshots.homelab = { ...SNAPSHOT, unhealthy: 5 };
    await userEvent.click(canvas.getByRole("tab", { name: "Home" }));
    await waitFor(() => expect(canvas.getByText("Unhealthy").nextElementSibling).toHaveTextContent("5"));
  },
};
