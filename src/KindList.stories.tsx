import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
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

/** New for each story: a workspace answers a request once. */
let showNotes: { view: string };
const OUTAGE: Outage = { error: { kind: "failed", message: "No route to host" }, attempt: 1, since: 0, retryAt: 0 };

// The one table view of the story, answered as src-tauri/src/table.rs does.
let rows: Row[];
let updates: Channel<Window | Notice> | undefined;
let opened = 0;
/** Why `open_table` rejects, while set. */
let refusal: { kind: string; message: string } | undefined;
/** What a restart answers, and the object the user may not change. */
let restart: (name: string) => Promise<void>;
let denied: string | undefined;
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
    showNotes = { view: "notes" };
    opened = 0;
    refusal = undefined;
    restart = fn(async () => {});
    denied = undefined;
    mockIPC((command, args) => {
      const sent = args as { updates: Channel<Window | Notice>; offset: number; limit: number };
      if (command === "sidebar_kinds") return [{ group: "", kind: "Pod", plural: "pods", namespace: "", locked: false }];
      if (command === "restart_resource") return restart((args as { name: string }).name);
      if (command === "open_table") {
        updates = sent.updates;
        opened += 1;
        if (refusal) throw refusal;
        return 1;
      }
      if (command === "table_window") {
        asked = { offset: sent.offset, limit: sent.limit };
        updates!.onmessage({ asked: true, columns: COLUMNS, ...windowOf() });
      }
      if (command === "can_i") return { allowed: (args as { name: string }).name !== denied, reason: "", plural: "deployments" };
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
        show={showNotes}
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

/** The updates still on their way when a list closes bring back neither its badge nor its outage. */
export const ClosedList: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    const tab = (title: string) => [...canvasElement.querySelectorAll<HTMLElement>(".dv-tab")].find((tab) => tab.textContent === title)!;
    await userEvent.click(await waitFor(() => tab("Pod list")));
    await canvas.findByRole("row", { name: /web/ });
    await waitFor(() => expect(args.onBadge).toHaveBeenLastCalledWith("homelab", "/Pod", { problems: undefined, namespace: undefined }));
    await userEvent.click(tab("Notes"));
    await waitFor(() => expect(asked).toEqual({ offset: 0, limit: 0 }));
    await userEvent.click(tab("Pod list").querySelector(".ws-tab-close")!);
    await waitFor(() => expect(args.onBadge).toHaveBeenLastCalledWith("homelab", "/Pod", undefined));
    change([pod("worker", true)]);
    updates!.onmessage({ outage: OUTAGE });
    await expect(args.onBadge).toHaveBeenLastCalledWith("homelab", "/Pod", undefined);
    await expect(args.onOutage).toHaveBeenLastCalledWith("homelab", expect.any(String), undefined);
  },
};

/** A list that cannot open says why; Retry opens it again. */
export const RetryAFailure: Story = {
  beforeEach: () => {
    refusal = { kind: "failed", message: "the API server did not answer in 10 s" };
  },
  play: async ({ canvas, canvasElement }) => {
    const tab = [...canvasElement.querySelectorAll<HTMLElement>(".dv-tab")].find((tab) => tab.textContent === "Pod list")!;
    await userEvent.click(tab);
    await expect(await canvas.findByText("Cannot list Pods")).toBeVisible();
    refusal = undefined;
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByRole("row", { name: /web/ })).toBeVisible();
    await expect(canvas.queryByText("Cannot list Pods")).toBeNull();
    await expect(opened).toBe(2);
  },
};

const DEPLOYMENTS = { kind: "apps/Deployment", label: "Deployments", readOnly: false };
const showList = async (canvasElement: HTMLElement) =>
  userEvent.click(await waitFor(() => [...canvasElement.querySelectorAll<HTMLElement>(".dv-tab")].find((tab) => tab.textContent === "Pod list")!));

/** Rows are selected by key and by pointer, stay so out of the window, and each target of the restart gets its own result. */
export const RestartSeveral: Story = {
  args: DEPLOYMENTS,
  beforeEach: () => {
    rows = Array.from({ length: 200 }, (_, i) => pod(`web-${String(i).padStart(3, "0")}`));
    let failures = 1;
    restart = fn(async (name) => {
      if (name === "web-199" && failures-- > 0) throw { kind: "failed", message: "the API server did not answer" };
    });
    denied = "web-002";
  },
  play: async ({ canvas, canvasElement, args }) => {
    await showList(canvasElement);
    const first = await canvas.findByRole("row", { name: /web-000/ });
    first.focus();
    await userEvent.keyboard("xjj");
    await expect(canvas.getByRole("checkbox", { name: "Select web-000 in shop" })).toBeChecked();
    // The pointer selects without opening the detail, and leaves the keys on the row.
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select web-001 in shop" }));
    await expect(canvas.getByRole("row", { name: /web-001/ })).toHaveFocus();
    await userEvent.keyboard("xjx");
    await expect(canvas.getByRole("checkbox", { name: "Select web-001 in shop" })).not.toBeChecked();
    await expect(args.onOpen).not.toHaveBeenCalled();

    await userEvent.keyboard("G");
    await waitFor(() => expect(canvas.getByRole("row", { name: /web-199/ })).toHaveFocus());
    await expect(canvas.queryByRole("row", { name: /web-000/ })).toBeNull();
    await userEvent.keyboard("x");
    await expect(canvas.getByText("3 selected")).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Restart 3 deployments" }));
    const dialog = canvas.getByRole("dialog", { name: "Restart 3 deployments?" });
    const targets = () => within(dialog).getAllByRole("listitem").map((item) => item.textContent);
    await waitFor(() => expect(targets()).toEqual(["shop/web-000", expect.stringMatching(/^shop\/web-002Left out. Your user on homelab may not patch/), "shop/web-199"]));
    await userEvent.click(within(dialog).getByRole("button", { name: "Restart 2 deployments" }));
    await waitFor(() => expect(targets()[0]).toBe("shop/web-000Restarted"));
    await waitFor(() => expect(targets()[2]).toBe("shop/web-199the API server did not answer"));
    await expect(within(dialog).getByRole("status")).toHaveTextContent("1 of 3 restarted, 1 failed");
    await userEvent.click(within(dialog).getByRole("button", { name: "Retry 1 deployment" }));
    await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent(/^2 of 3 restarted$/));
    await expect((restart as ReturnType<typeof fn>).mock.calls.flat()).toEqual(["web-000", "web-199", "web-199"]);
    await expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.queryByRole("dialog")).toBeNull();
    // Only what was not restarted stays selected.
    await expect(canvas.getByText("1 selected")).toBeVisible();
    await waitFor(() => expect(canvas.getByRole("row", { name: /web-199/ })).toHaveFocus());
  },
};

/** On production, several restarts ask for the name of the cluster. */
export const RestartSeveralOnProduction: Story = {
  args: { ...DEPLOYMENTS, settings: { environment: "production" } },
  play: async ({ canvas, canvasElement }) => {
    await showList(canvasElement);
    await userEvent.click(await canvas.findByRole("checkbox", { name: "Select web in shop" }));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select api in shop" }));
    await userEvent.click(canvas.getByRole("button", { name: "Restart 2 deployments" }));
    const dialog = canvas.getByRole("dialog", { name: "Restart 2 deployments?" });
    const confirm = within(dialog).getByRole("button", { name: "Restart 2 deployments" });
    await expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByRole("textbox"), "homelab");
    await expect(confirm).toBeEnabled();
  },
};

/** Read-only mode has no row to select. */
export const NothingToSelectReadOnly: Story = {
  args: { ...DEPLOYMENTS, readOnly: true },
  play: async ({ canvas, canvasElement }) => {
    await showList(canvasElement);
    (await canvas.findByRole("row", { name: /web/ })).focus();
    await userEvent.keyboard("x");
    await expect(canvas.queryByRole("checkbox", { name: /^Select/ })).toBeNull();
    await expect(canvas.queryByText(/selected$/)).toBeNull();
  },
};
