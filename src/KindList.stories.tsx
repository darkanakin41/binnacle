import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { KindList } from "./KindList";
import type { Notice, Outage, Row, Window } from "./table";
import { Workspace } from "./components/organisms/Workspace/Workspace";

const COLUMNS = ["Name", "Status"].map((name) => ({ name, type: "string", format: "", priority: 0 }));
const pod = (name: string, failing = false): Row => ({
  key: `shop/${name}`,
  namespace: "shop",
  name,
  created: "2026-11-01T00:00:00Z",
  cells: [name, failing ? "CrashLoopBackOff" : "Running"],
  health: { status: failing ? "fail" : "ok", problem: failing },
  managedBy: "",
});

const SHOW_NOTES = { view: "notes" };
const OUTAGE: Outage = { error: { kind: "failed", message: "No route to host" }, attempt: 1, since: 0, retryAt: 0 };

// The one table view of the story, answered as src-tauri/src/table.rs does.
let rows: Row[];
let updates: Channel<Window | Notice> | undefined;
let opened = 0;
let asked: { offset: number; limit: number };
const windowOf = (): Window => {
  const fail = rows.filter((row) => row.health.problem).length;
  return {
    total: rows.length,
    offset: asked.offset,
    count: rows.length,
    all: rows.length,
    hidden: 0,
    rows: rows.slice(asked.offset, asked.offset + asked.limit),
    counts: { statuses: { fail, ok: rows.length - fail }, problems: fail, managers: {}, values: {} },
  };
};
/** The rows change on the cluster: Rust sends the new counts, and the rows only when the window has some. */
const change = (next: Row[]) => {
  rows = next;
  const { rows: sent, ...sizes } = windowOf();
  updates!.onmessage({ ...sizes, ...(sent!.length > 0 && { rows: sent }) });
};

const meta = {
  title: "Organisms/KindList",
  component: KindList,
  args: {
    context: "homelab",
    cluster: "homelab",
    kind: "/Pod",
    label: "Pods",
    onOpen: fn(),
    onClose: fn(),
    onOutage: fn(),
    onBadge: fn(),
    onSearch: fn(),
    onSettings: fn(),
    onSwitchCluster: fn(),
    metricsApi: true,
    readOnly: true,
  },
  beforeEach: () => {
    rows = [pod("web"), pod("api")];
    updates = undefined;
    opened = 0;
    mockIPC((command, args) => {
      const sent = args as { updates: Channel<Window | Notice>; offset: number; limit: number };
      if (command === "sidebar_kinds") return [{ group: "", kind: "Pod", plural: "pods", namespace: "", locked: false }];
      if (command === "open_table") {
        updates = sent.updates;
        opened += 1;
        return 1;
      }
      if (command === "table_window") {
        asked = { offset: sent.offset, limit: sent.limit };
        updates!.onmessage({ asked: true, columns: COLUMNS, ...windowOf() });
      }
      if (command === "can_i") return { allowed: true, reason: "", plural: "pods" };
      return null;
    });
    return clearMocks;
  },
  render: (args) => (
    <div style={{ height: 480 }}>
      <Workspace
        cluster="homelab"
        views={{ pods: { title: "Pod list", content: <KindList {...args} /> }, notes: { title: "Notes", content: <p>Notes</p> } }}
        saved={{}}
        onSave={() => {}}
        show={SHOW_NOTES}
      />
    </div>
  ),
} satisfies Meta<typeof KindList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A list in a hidden tab asks for no rows, still tells its badge and its outage, and is current when shown again. */
export const HiddenTab: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    const tab = (title: string) => [...canvasElement.querySelectorAll<HTMLElement>(".dv-tab")].find((tab) => tab.textContent === title)!;
    await userEvent.click(await waitFor(() => tab("Pod list")));
    const web = await canvas.findByRole("row", { name: /web/ });
    await waitFor(() => expect(args.onBadge).toHaveBeenLastCalledWith("homelab", "/Pod", { problems: undefined, namespace: undefined }));

    await userEvent.click(tab("Notes"));
    await waitFor(() => expect(asked).toEqual({ offset: 0, limit: 0 }));
    change([pod("worker", true), pod("web"), pod("api")]);
    await expect(args.onBadge).toHaveBeenLastCalledWith("homelab", "/Pod", { problems: { status: "fail", count: 1 }, namespace: undefined });
    await expect(web.isConnected).toBe(false);
    updates!.onmessage({ outage: OUTAGE });
    await waitFor(() => expect(args.onOutage).toHaveBeenLastCalledWith("homelab", expect.any(String), OUTAGE));
    updates!.onmessage({ live: true });
    await waitFor(() => expect(args.onOutage).toHaveBeenLastCalledWith("homelab", expect.any(String), undefined));

    await userEvent.click(tab("Pod list"));
    await expect(await canvas.findByRole("row", { name: /worker/ })).toBeVisible();
    await expect(canvas.getAllByRole("row")).toHaveLength(4);
  },
};

/** A list that fails keeps its rows with their age; Retry reads it again and gives the rows the focus. */
export const RetryAFailure: Story = {
  play: async ({ canvas, canvasElement }) => {
    const tab = [...canvasElement.querySelectorAll<HTMLElement>(".dv-tab")].find((tab) => tab.textContent === "Pod list")!;
    await userEvent.click(tab);
    await canvas.findByRole("row", { name: /web/ });
    updates!.onmessage({ error: { kind: "failed", message: "the API server did not answer in 10 s" } });
    await expect(await canvas.findByText("Cannot list Pods")).toBeVisible();
    await expect(canvas.getByText(/^Showing the list from \d\d:\d\d:\d\d, less than a minute old\.$/)).toBeVisible();
    await expect(canvas.getByRole("row", { name: /web/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(opened).toBe(2));
    await expect(canvas.queryByText("Cannot list Pods")).toBeNull();
    await expect(canvas.getByRole("row", { name: /web/ })).toHaveFocus();
  },
};
