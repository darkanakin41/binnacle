import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { useDeleted, useFullWidth } from "./pane";
import { Workspace, type NamedLayout } from "./Workspace";

const meta = {
  title: "Organisms/Workspace",
  component: Workspace,
  args: {
    cluster: "homelab",
    views: {
      pods: { title: "Pods", content: <p style={{ padding: 16 }}>64 pods</p> },
      logs: { title: "Logs", content: <p style={{ padding: 16 }}>open-webui logs</p> },
    },
    saved: {},
    onSave: fn(),
  },
  decorators: [(Story) => <div style={{ height: 480 }}>{Story()}</div>],
} satisfies Meta<typeof Workspace>;
export default meta;
type Story = StoryObj<typeof meta>;

const groups = (root: HTMLElement) => root.querySelectorAll(".dv-groupview");

// Dockview reads the dragged panel from its own state, so plain drag events stand in for the mouse.
function drag(target: Element, type: string, dataTransfer: DataTransfer, at: "center" | "bottom" = "center") {
  const box = target.getBoundingClientRect();
  const clientX = box.left + box.width / 2;
  const clientY = at === "bottom" ? box.bottom - box.height / 8 : box.top + box.height / 2;
  target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX, clientY, dataTransfer }));
}

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("64 pods")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Layout Default" })).toBeVisible();
  },
};

/** The command palette asks for a view: its tab opens once and shows. */
export const ShowView: Story = {
  args: { show: { view: "logs" } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("open-webui logs")).toBeVisible();
    await expect(canvas.getAllByText("Logs")).toHaveLength(1);
  },
};

/** A view takes the focus as it opens, not again when a layout puts it back: the layout button keeps it. */
export const ResetKeepsTheFocus: Story = {
  args: { show: { view: "pods" } },
  play: async ({ canvas, canvasElement }) => {
    const view = () => canvas.getByText("64 pods").closest(".ws-view");
    await waitFor(() => expect(view()).toHaveFocus());
    const before = view();
    const layout = canvas.getByRole("button", { name: "Layout Default" });
    layout.focus();
    await userEvent.keyboard("{Enter}");
    canvas.getByRole("button", { name: "Reset to default" }).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(view()).not.toBe(before));
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(1));
    await expect(layout).toHaveFocus();
  },
};

/** Ctrl \ splits right, Ctrl - splits down, Ctrl Shift arrows move between the panes and Ctrl Shift W closes the tab. */
export const PaneKeys: Story = {
  args: { views: { pods: { title: "Pods", content: <button type="button">Pods pane</button> } } },
  play: async ({ canvas, canvasElement }) => {
    const first = await canvas.findByRole("button", { name: "Pods pane" });
    first.focus();
    await userEvent.keyboard("{Control>}\\{/Control}");
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));
    await userEvent.keyboard("{Control>}-{/Control}");
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(3));
    // The split below is in the right column; left of it is the first pane.
    await userEvent.keyboard("{Control>}{Shift>}{ArrowLeft}{/Shift}{/Control}");
    await expect(first).toHaveFocus();
    await userEvent.keyboard("{Control>}{Shift>}{ArrowRight}{/Shift}{/Control}");
    await expect(first).not.toHaveFocus();
    await userEvent.keyboard("{Control>}{Shift>}W{/Shift}{/Control}");
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));
  },
};

const active = (root: HTMLElement) => root.querySelector(".dv-active-group")!;

/** Ctrl Alt Right, Left and Down split the active pane to that side; not while typing in a field. */
export const SplitArrowKeys: Story = {
  args: {
    views: {
      pods: {
        title: "Pods",
        content: (
          <>
            <button type="button">Pods pane</button>
            <input aria-label="Filter" />
          </>
        ),
      },
    },
  },
  play: async ({ canvas, canvasElement }) => {
    (await canvas.findByRole("button", { name: "Pods pane" })).focus();
    const splits = async (arrow: string, count: number, beside: (before: DOMRect, after: DOMRect) => boolean) => {
      const before = active(canvasElement);
      await userEvent.keyboard(`{Control>}{Alt>}{${arrow}}{/Alt}{/Control}`);
      await waitFor(() => expect(groups(canvasElement)).toHaveLength(count));
      await expect(beside(before.getBoundingClientRect(), active(canvasElement).getBoundingClientRect())).toBe(true);
    };
    await splits("ArrowRight", 2, (before, after) => after.left >= before.right - 1);
    await splits("ArrowLeft", 3, (before, after) => after.right <= before.left + 1);
    await splits("ArrowDown", 4, (before, after) => after.top >= before.bottom - 1);

    canvas.getAllByRole("textbox", { name: "Filter" })[0].focus();
    await userEvent.keyboard("{Control>}{Alt>}{ArrowDown}{/Alt}{/Control}");
    await expect(groups(canvasElement)).toHaveLength(4);
  },
};

/** A tab dragged over the bottom of a pane: the overlay shows where it will land. */
export const DropZoneOverlay: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    await canvas.findByText("64 pods");
    await userEvent.click(canvas.getByRole("button", { name: "Split right" }));
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));

    const [left, right] = groups(canvasElement);
    const tab = right.querySelector(".dv-tab")!;
    const content = left.querySelector(".dv-content-container")!;
    const dataTransfer = new DataTransfer();
    drag(tab, "dragstart", dataTransfer);
    drag(content, "dragenter", dataTransfer, "bottom");
    drag(content, "dragover", dataTransfer, "bottom");

    const overlay = left.querySelector<HTMLElement>(".dv-drop-target-selection");
    await expect(overlay).toBeVisible();
    await expect(getComputedStyle(overlay!).borderTopStyle).toBe("solid");

    drag(content, "drop", dataTransfer, "bottom");
    drag(tab, "dragend", dataTransfer);
    await waitFor(() => expect(left.querySelector(".dv-drop-target-selection")).toBeNull());
    // Dropped below the left pane: the two panes now stack.
    const [top, bottom] = [...groups(canvasElement)].map((g) => g.getBoundingClientRect());
    await expect(bottom.top).toBeGreaterThanOrEqual(top.bottom);
    await expect(args.onSave).toHaveBeenCalled();
  },
};

/** Named layouts: save a copy, split it, then switch with Alt+1 and Alt+2. */
export const Layouts: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    await canvas.findByText("64 pods");
    await userEvent.click(canvas.getByRole("button", { name: "Layout Default" }));
    await userEvent.click(canvas.getByRole("button", { name: "Save current layout as..." }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Layout name" }), "Debug{Enter}");
    await expect(canvas.getByRole("button", { name: "Layout Debug" })).toBeVisible();
    // The active layout keeps each change, so the split lands in Debug only.
    await userEvent.click(canvas.getByRole("button", { name: "Split right" }));
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));

    await userEvent.keyboard("{Alt>}1{/Alt}");
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(1));
    await expect(canvas.getByRole("button", { name: "Layout Default" })).toBeVisible();
    await userEvent.keyboard("{Alt>}2{/Alt}");
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));

    await expect(args.onSave).toHaveBeenLastCalledWith({
      homelab: {
        active: 1,
        layouts: [expect.objectContaining({ name: "Default" }), expect.objectContaining({ name: "Debug" })],
      },
    });
  },
};

/** A view shown by id and title, like a kind's list from the sidebar, renders through `render`. */
export const RendersAView: Story = {
  args: {
    show: { view: "kind:/Pod", title: "Pods" },
    render: (view, title) => <p style={{ padding: 16 }}>{`${title} from ${view}`}</p>,
  },
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText("Pods from kind:/Pod")).toBeVisible();
    // The first view of the new layout, then the opened one.
    await expect([...canvasElement.querySelectorAll(".dv-tab")].map((tab) => tab.textContent)).toEqual(["Pods", "Pods"]);
  },
};

function Beside(args: Parameters<typeof Workspace>[0]) {
  const [show, setShow] = useState<{ view: string; beside: boolean }>();
  return (
    <>
      {["pod-a", "pod-b"].map((view) => (
        <button key={view} type="button" onClick={() => setShow({ view, beside: true })}>
          {`Select ${view}`}
        </button>
      ))}
      <Workspace {...args} show={show} />
    </>
  );
}

/** A list's selected row opens beside it; the next one replaces it there, so the list stays in view. */
export const ShowBeside: Story = {
  args: { render: (view) => <p style={{ padding: 16 }}>{`Detail of ${view}`}</p> },
  render: (args) => <Beside {...args} />,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByText("64 pods");
    await userEvent.click(canvas.getByRole("button", { name: "Select pod-a" }));
    await expect(await canvas.findByText("Detail of pod-a")).toBeVisible();
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));
    await userEvent.click(canvas.getByRole("button", { name: "Select pod-b" }));
    await expect(await canvas.findByText("Detail of pod-b")).toBeVisible();
    await expect(canvas.queryByText("Detail of pod-a")).toBeNull();
    await expect(groups(canvasElement)).toHaveLength(2);
    await expect(canvas.getByText("64 pods")).toBeVisible();
  },
};

// The layout with three tabs in one pane, the first one shown, as a restart restores it.
const RESTORED = {
  grid: {
    root: { type: "branch", data: [{ type: "leaf", data: { views: ["a-1", "b-1", "c-1"], activeView: "a-1", id: "1" }, size: 800 }], size: 480 },
    width: 800,
    height: 480,
    orientation: "HORIZONTAL",
  },
  panels: Object.fromEntries(["a", "b", "c"].map((view) => [`${view}-1`, { id: `${view}-1`, contentComponent: "view", params: { view, title: `Tab ${view}` }, title: `Tab ${view}` }])),
  activeGroup: "1",
} as unknown as NamedLayout["layout"];

const mounted = fn();
function Session({ view }: { view: string }) {
  const [typed, setTyped] = useState(0);
  useEffect(() => {
    mounted(`open ${view}`);
    return () => mounted(`close ${view}`);
  }, [view]);
  return <button type="button" style={{ margin: 16 }} onClick={() => setTyped(typed + 1)}>{`Session ${view}, typed ${typed}`}</button>;
}

/** A restored layout mounts only the tab it shows; a tab opened once keeps its session while it is hidden. */
export const MountsWhenShown: Story = {
  args: { saved: { homelab: { active: 0, layouts: [{ name: "Default", layout: RESTORED }] } }, render: (view) => <Session view={view} /> },
  beforeEach: () => {
    mounted.mockClear();
  },
  play: async ({ canvas, canvasElement }) => {
    const tab = (title: string) => [...canvasElement.querySelectorAll<HTMLElement>(".dv-tab")].find((tab) => tab.textContent === title)!;
    await userEvent.click(await canvas.findByRole("button", { name: "Session a, typed 0" }));
    await expect(mounted.mock.calls).toEqual([["open a"]]);

    await userEvent.click(tab("Tab b"));
    await expect(await canvas.findByRole("button", { name: "Session b, typed 0" })).toBeVisible();
    await userEvent.click(tab("Tab a"));
    await expect(await canvas.findByRole("button", { name: "Session a, typed 1" })).toBeVisible();
    await expect(mounted.mock.calls).toEqual([["open a"], ["open b"]]);
  },
};

const saved = (layout: NamedLayout["layout"]) => ({ homelab: { active: 0, layouts: [{ name: "Default", layout }] } });
const tabs = (root: HTMLElement) => [...root.querySelectorAll(".dv-tab")].map((tab) => tab.textContent);

/** A saved layout with a tab the app no longer opens keeps the others, and tells which one shows. */
export const DropsARetiredTab: Story = {
  args: { saved: saved(RESTORED), opens: (view) => view !== "a", onActive: fn(), render: (view) => <p style={{ padding: 16 }}>{`View ${view}`}</p> },
  play: async ({ canvasElement, args }) => {
    await waitFor(() => expect(tabs(canvasElement)).toEqual(["Tab b", "Tab c"]));
    const shown = canvasElement.querySelector(".dv-active-tab")!.textContent!;
    await expect(args.onActive).toHaveBeenLastCalledWith(shown.slice(4));
    await expect(canvasElement.querySelector(".ws-view")).toHaveTextContent(`View ${shown.slice(4)}`);
  },
};

/** With no tab left, it opens the first view, as a new layout does. */
export const DropsEveryTab: Story = {
  args: { saved: saved(RESTORED), opens: (view) => view === "pods" },
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText("64 pods")).toBeVisible();
    await expect(tabs(canvasElement)).toEqual(["Pods"]);
  },
};

// Throws until the story fixes it, like a section that reads a field the API left null.
const hpa = { metrics: null as string[] | null };
function Metrics() {
  return <p style={{ padding: 16 }}>{hpa.metrics!.join(", ")}</p>;
}

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" style={{ margin: 16 }} onClick={() => setCount(count + 1)}>
      {`Clicked ${count}`}
    </button>
  );
}

/** A view that throws shows its error in its own pane; the pane beside it keeps working, and Reload mounts the view again. */
export const CrashedPane: Story = {
  args: {
    views: { counter: { title: "Counter", content: <Counter /> }, hpa: { title: "HPA", content: <Metrics /> } },
    show: { view: "hpa", beside: true },
  },
  beforeEach: () => {
    hpa.metrics = null;
  },
  play: async ({ canvas, canvasElement }) => {
    // Dockview has an alert live region of its own.
    const alert = (await canvas.findByText("This view crashed")).parentElement!;
    await waitFor(() => expect(groups(canvasElement)).toHaveLength(2));
    const [left, right] = groups(canvasElement);
    await expect(right).toContainElement(alert);
    await expect(left.querySelector(".crashed")).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: "Clicked 0" }));
    await expect(canvas.getByRole("button", { name: "Clicked 1" })).toBeVisible();

    hpa.metrics = ["cpu 40%"];
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }));
    await expect(await canvas.findByText("cpu 40%")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Clicked 1" })).toBeVisible();
  },
};

function Editor({ onClose }: { onClose: () => void }) {
  useFullWidth();
  return (
    <button type="button" onClick={onClose}>
      Close the editor
    </button>
  );
}
function Detail() {
  const [editing, setEditing] = useState(false);
  return editing ? (
    <Editor onClose={() => setEditing(false)} />
  ) : (
    <button type="button" onClick={() => setEditing(true)}>
      Edit
    </button>
  );
}

/** A view takes the whole workspace until it gives it back, which no saved layout keeps. */
export const FullWidth: Story = {
  args: { show: { view: "detail", title: "Pod web", beside: true }, render: (view) => view === "detail" && <Detail /> },
  play: async ({ canvas, canvasElement, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit" }));
    await waitFor(() => expect(canvas.getByText("64 pods")).not.toBeVisible());
    const [pane] = [...groups(canvasElement)].filter((group) => group.textContent?.includes("Close the editor"));
    await expect(pane.clientWidth).toBeGreaterThan(canvasElement.clientWidth * 0.9);
    // A layout saved meanwhile, as when the window resizes, has both panes at their width.
    await waitFor(() => expect(args.onSave).toHaveBeenCalled());
    await userEvent.click(canvas.getByRole("button", { name: "Close the editor" }));
    await waitFor(() => expect(canvas.getByText("64 pods")).toBeVisible());
    await expect(JSON.stringify((args.onSave as ReturnType<typeof fn>).mock.calls)).not.toContain("maximizedNode");
  },
};

function Gone() {
  useDeleted(true);
  return <p>Deleted at 13:02</p>;
}

/** The tab of a deleted object says so, which no saved layout keeps. */
export const DeletedTab: Story = {
  args: { show: { view: "detail", title: "Pod web", beside: true }, render: (view) => view === "detail" && <Gone /> },
  play: async ({ canvas, args }) => {
    const tab = await canvas.findByRole("tab", { name: "Pod web Deleted" });
    await expect(tab).toHaveTextContent("Pod web Deleted");
    await expect(JSON.stringify((args.onSave as ReturnType<typeof fn>).mock.calls)).not.toContain("Deleted");
  },
};
