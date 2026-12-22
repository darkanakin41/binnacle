import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, mocked, userEvent } from "storybook/test";
import type { Level, LogLine, StreamState } from "../../../logs";
import { LogView } from "./LogView";

// Sample lines, as `log_window` sends them. Lines are never selected or disabled.
const time = (second: number) => `2026-11-21T14:06:${String(40 + second).padStart(2, "0")}.112000000Z`;

const TEXTS = [
  '10.0.100.1 - - "GET /api/v1/repos/search?q=helm HTTP/2.0" 200 1432 12ms',
  '10.0.100.1 - - "POST /api/chat/completions HTTP/2.0" 502 11 3ms',
  'level=warning msg="Error while connecting to backend" error="connect: connection refused"',
  '10.0.100.1 - - "GET /api/models HTTP/2.0" 502 11 2ms',
  'level=error msg="Unable to obtain ACME certificate for domains" domains=[git.home.arpa]',
  '10.0.100.23 - - "GET /api/ping HTTP/1.1" 200 2 0ms',
];

// As Rust reads them.
const levelOf = (text: string): Level => (text.startsWith("level=warning") ? "warn" : text.startsWith("level=error") ? "error" : "other");
const LINES: LogLine[] = TEXTS.map((text, i) => ({ seq: i + 1, stream: i % 2, time: time(i), text, level: levelOf(text), rows: 1 }));
const TWO: StreamState[] = [
  { pod: "traefik-6d8f9c7b5-abq4z", ended: false, dropped: false },
  { pod: "traefik-6d8f9c7b5-kd8wm", ended: false, dropped: false },
];

const meta = {
  title: "Organisms/LogView",
  component: LogView,
  args: {
    label: "deployment/traefik",
    streams: TWO,
    lines: LINES,
    row: 0,
    rows: LINES.length,
    total: LINES.length,
    width: Math.max(...TEXTS.map((text) => text.length)),
    search: "",
    onSearch: fn(),
    matches: 0,
    onMatch: fn(),
    received: LINES.length,
    following: true,
    onFollow: fn(),
    level: "other",
    onLevel: fn(),
    wrap: false,
    onWrap: fn(),
    timestamps: true,
    onTimestamps: fn(),
    previous: false,
    onPrevious: fn(),
    containers: ["traefik"],
    container: "traefik",
    onContainer: fn(),
    onDownload: fn(),
    onRange: fn(),
  },
  decorators: [(Story) => <div style={{ width: 720, height: 360 }}>{Story()}</div>],
} satisfies Meta<typeof LogView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Two pods, each line tagged with its pod; the header names the container and tells the pods apart by suffix. */
export const SeveralPods: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText("2 pods, container traefik")).toBeVisible();
    // The full name is there for screen readers.
    await expect(canvas.getByRole("list", { name: "Pods" })).toHaveTextContent("traefik-6d8f9c7b5-kd8wm");
    await expect(canvas.getByText("kd8wm")).toBeVisible();
    await expect(canvas.getByText("level=error", { exact: false })).toBeVisible();
    await expect(canvas.getAllByText("B", { selector: ".logv-tag" })).toHaveLength(4);
    await expect(canvas.getByText("14:06:40.112")).toBeVisible();
  },
};

const LONG = `level=error msg="request failed" trace=${"0123456789abcdef".repeat(12)} end-of-line`;

/** A line wider than the pane scrolls sideways to its end instead of being cut. */
export const LongLine: Story = {
  args: { lines: [...LINES, { seq: 7, stream: 0, time: time(6), text: LONG, level: "error", rows: 1 }], rows: LINES.length + 1, total: LINES.length + 1, width: LONG.length },
  play: async ({ canvas, args }) => {
    const log = canvas.getByRole("log");
    await expect(log.scrollWidth).toBeGreaterThan(log.clientWidth);
    const end = canvas.getByText(LONG);
    log.scrollLeft = log.scrollWidth;
    await expect(end.getBoundingClientRect().right).toBeLessThanOrEqual(log.getBoundingClientRect().right + 1);
    log.focus();
    await userEvent.keyboard("w");
    await expect(args.onWrap).toHaveBeenCalledWith(true);
  },
};

/** Wrapped, the long line takes the rows Rust counted for it, and nothing scrolls sideways. */
export const Wrapped: Story = {
  args: { ...LongLine.args, wrap: true, lines: [...LINES, { seq: 7, stream: 0, time: time(6), text: LONG, level: "error", rows: 4 }], rows: LINES.length + 4 },
  play: async ({ canvas, args }) => {
    const log = canvas.getByRole("log");
    await expect(log.scrollWidth).toBeLessThanOrEqual(log.clientWidth);
    const line = canvas.getByText(LONG).closest(".logv-line")!;
    await expect(line.getBoundingClientRect().height).toBeGreaterThanOrEqual(4 * 20);
    // The columns a row holds, measured in the pane.
    const cols = mocked(args.onRange).mock.lastCall![2];
    await expect(cols).toBeGreaterThan(40);
    await expect(LONG.length / cols).toBeLessThanOrEqual(4);
    await userEvent.click(canvas.getByRole("button", { name: "Wrap" }));
    await expect(args.onWrap).toHaveBeenCalledWith(false);
  },
};

/** Rust reads the level of each line: warnings and errors take their status colour, and the Level filter asks Rust
 * for only those. */
export const Levels: Story = {
  play: async ({ canvas, args }) => {
    const warning = canvas.getByText("level=warning", { exact: false });
    await expect(warning.closest(".logv-line")).toHaveClass("warn");
    await expect(canvas.getByText("level=error", { exact: false }).closest(".logv-line")).toHaveClass("error");
    await expect(getComputedStyle(warning).color).not.toBe(getComputedStyle(canvas.getByText("/api/ping", { exact: false })).color);
    await userEvent.click(canvas.getByRole("radio", { name: "Warn+" }));
    await expect(args.onLevel).toHaveBeenCalledWith("warn");
  },
};

export const OnlyErrors: Story = {
  args: { level: "error", lines: [], total: 0, rows: 0 },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("radio", { name: "Error" })).toBeChecked();
    await expect(canvas.getByText("No line at this level.")).toBeVisible();
  },
};

export const OnePod: Story = {
  args: { label: "pod/traefik-6d8f9c7b5-abq4z", streams: TWO.slice(0, 1), lines: LINES.map((line) => ({ ...line, stream: 0 })), containers: ["traefik", "metrics"] },
  play: async ({ canvas, args }) => {
    await expect(canvas.queryByRole("list", { name: "Pods" })).toBeNull();
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Container" }), "metrics");
    await expect(args.onContainer).toHaveBeenCalledWith("metrics");
  },
};

/** The search keeps every line: lines with a match are tinted, the current match stands out, and n, N, Enter and
 * Esc move or clear it. Searching stops following. */
export const Search: Story = {
  args: { search: "502", matches: 2, match: { nth: 1, row: 3 }, following: false },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("2 of 2")).toBeVisible();
    await expect(canvas.getByText("Paused while you search.", { exact: false })).toBeVisible();
    const log = canvas.getByRole("log");
    await expect(log.querySelectorAll(".logv-line")).toHaveLength(LINES.length);
    await expect(log.querySelectorAll(".logv-line.hit")).toHaveLength(2);
    const marks = canvas.getAllByText("502", { selector: "mark" });
    await expect(marks.map((mark) => mark.classList.contains("cur"))).toEqual([false, true]);
    await expect(marks[1]).toHaveTextContent("502");
    await expect(marks[1].closest(".logv-line")).toHaveTextContent("/api/models");
    log.focus();
    await userEvent.keyboard("n");
    await expect(args.onMatch).toHaveBeenLastCalledWith(1);
    await userEvent.keyboard("N");
    await expect(args.onMatch).toHaveBeenLastCalledWith(-1);
    await userEvent.click(canvas.getByRole("searchbox", { name: "Search the logs" }));
    await userEvent.keyboard("{Enter}");
    await expect(args.onMatch).toHaveBeenLastCalledWith(1);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect(args.onMatch).toHaveBeenLastCalledWith(-1);
    await userEvent.keyboard("n");
    await expect(args.onMatch).toHaveBeenCalledTimes(4);
    await userEvent.keyboard("{Escape}");
    await expect(args.onSearch).toHaveBeenLastCalledWith("");
  },
};

export const NoMatch: Story = {
  args: { search: "absent", matches: 0, match: null },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No match")).toBeVisible();
    await expect(canvas.getByRole("log").querySelectorAll(".logv-line.hit")).toHaveLength(0);
  },
};

export const Typing: Story = {
  render: function Render(args) {
    const [search, setSearch] = useState("");
    return (
      <LogView
        {...args}
        search={search}
        onSearch={(next) => {
          setSearch(next);
          args.onSearch(next);
        }}
      />
    );
  },
  play: async ({ canvas, args }) => {
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search the logs" }), "acme");
    await expect(args.onSearch).toHaveBeenLastCalledWith("acme");
  },
};

export const Toggles: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Timestamps" }));
    await expect(args.onTimestamps).toHaveBeenCalledWith(false);
    await userEvent.click(canvas.getByRole("button", { name: "Previous container" }));
    await expect(args.onPrevious).toHaveBeenCalledWith(true);
    await userEvent.click(canvas.getByRole("button", { name: "Download" }));
    await expect(args.onDownload).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Following" }));
    await expect(args.onFollow).toHaveBeenCalledWith(false);
  },
};

/** The log of the container before the last restart, with when and how it ended. */
export const PreviousContainer: Story = {
  args: {
    label: "pod/open-webui-6c8d9b7f4-q7m2x",
    previous: true,
    container: "open-webui",
    containers: ["open-webui"],
    streams: [{ pod: "open-webui-6c8d9b7f4-q7m2x", ended: true, dropped: false, terminated: { finishedAt: "2026-11-21T14:04:22Z", exitCode: 137 } }],
    lines: LINES.map((line) => ({ ...line, stream: 0 })),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("previous container open-webui")).toBeVisible();
    await expect(canvas.getByText("Ended 14:04:22, exit 137")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Previous container" })).toHaveAttribute("aria-pressed", "true");
  },
};

export const WithoutTimestamps: Story = {
  args: { timestamps: false },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("14:06:40.112")).toBeNull();
  },
};

/** Scrolled up: new lines only grow the count of lines since the pause, and End or the button follows again. */
export const Paused: Story = {
  args: { following: false, received: 1000 },
  render: function Render(args) {
    const [received, setReceived] = useState(args.received);
    useEffect(() => setReceived((before) => before + 148), []);
    return <LogView {...args} received={received} />;
  },
  play: async ({ canvas, args }) => {
    await expect(await canvas.findByText("148 new lines")).toBeVisible();
    await expect(canvas.getByText("148 new lines").parentElement).toHaveTextContent("Paused. 148 new lines since 14:06:45.");
    await userEvent.click(canvas.getByRole("button", { name: /Jump to latest/ }));
    await expect(args.onFollow).toHaveBeenCalledWith(true);
    canvas.getByRole("log").focus();
    await userEvent.keyboard("{End}");
    await expect(args.onFollow).toHaveBeenCalledTimes(2);
  },
};

/** A full buffer drops its oldest line as a new one arrives: the lines that stay keep their rows, rather than every
 * row being rewritten with the line after it. */
export const FullBuffer: Story = {
  render: function Render(args) {
    const [lines, setLines] = useState(args.lines);
    const next = { seq: lines[lines.length - 1].seq + 1, stream: 0, time: time(9), text: "a new line", level: "other" as const, rows: 1 };
    return (
      <>
        <button type="button" onClick={() => setLines([...lines.slice(1), next])}>
          Next batch
        </button>
        <LogView {...args} lines={lines} />
      </>
    );
  },
  play: async ({ canvas }) => {
    const row = canvas.getByText(TEXTS[1]).closest(".logv-line");
    await userEvent.click(canvas.getByRole("button", { name: "Next batch" }));
    await expect(await canvas.findByText("a new line")).toBeVisible();
    await expect(canvas.getByText(TEXTS[1]).closest(".logv-line")).toBe(row);
  },
};

/** A stream that reached its limit of lines or bytes says that its oldest lines are gone. */
export const Dropped: Story = {
  args: { streams: [{ ...TWO[0], dropped: true }, TWO[1]] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Older lines dropped from 1 of 2 pods")).toBeVisible();
    const [full, other] = canvas.getAllByRole("listitem");
    await expect(full).toHaveAttribute("title", expect.stringContaining("Older lines dropped"));
    await expect(other).not.toHaveAttribute("title", expect.stringContaining("Older lines dropped"));
  },
};

export const DroppedOnePod: Story = {
  args: { ...OnePod.args, streams: [{ ...TWO[0], dropped: true }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Older lines dropped")).toBeVisible();
  },
};

/** A window far into a long log: spacers stand in for the lines out of view. */
export const Virtual: Story = {
  args: { row: 1000, rows: 5000, total: 5000, following: false },
  play: async ({ canvas, args }) => {
    const log = canvas.getByRole("log");
    await expect(log.scrollHeight).toBeGreaterThan(5000 * 20 - 1);
    const [, limit, , tail] = mocked(args.onRange).mock.lastCall!;
    const visible = Math.ceil(log.clientHeight / 20);
    // Following draws the visible rows and a small margin; scrolling keeps a wider one on both sides.
    await expect(tail).toBe(visible + 20);
    await expect(limit).toBeGreaterThan(tail);
  },
};

export const Waiting: Story = {
  args: { lines: [], total: 0, streams: [{ pod: "web-1", ended: false, dropped: false, error: 'container "web" is waiting to start: ContainerCreating' }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Waiting for the logs", { exact: false })).toHaveTextContent("ContainerCreating");
  },
};

export const Loading: Story = {
  args: { lines: [], total: 0, streams: [], loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("log")).toHaveAttribute("aria-busy", "true");
  },
};

export const Failed: Story = {
  args: { lines: [], total: 0, streams: [], error: "pods is forbidden: User cannot list resource pods" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("forbidden");
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

const JSON_LINES: LogLine[] = [
  ...LINES.slice(0, 2),
  { seq: 3, stream: 0, time: time(2), text: '{"level":"info","msg":"order placed","order":{"id":12345678901234567890,"items":3}}', level: "other", rows: 1 },
  { seq: 4, stream: 1, time: time(3), text: '{"level":"error","msg":"payment refused","code":"card_declined"}', level: "error", rows: 1 },
  { seq: 5, stream: 1, time: time(4), text: "{ not json }", level: "other", rows: 1 },
];

/** A JSON line opens with a field per line, from its button or with `o`; the buttons of the panel move to the next one. */
export const JsonLines: Story = {
  args: { lines: JSON_LINES, rows: 5, total: 5 },
  play: async ({ canvas, args }) => {
    await expect(canvas.getAllByRole("button", { name: "Open the line as JSON" })).toHaveLength(3);
    await userEvent.click(canvas.getAllByRole("button", { name: "Open the line as JSON" })[0]);
    // The line would move away while new ones arrive.
    await expect(args.onFollow).toHaveBeenCalledWith(false);
    const json = canvas.getByLabelText("Formatted line");
    await expect(json).toHaveFocus();
    await expect(json.textContent).toContain('\n  "order": {\n    "id": 12345678901234567890,\n');
    await userEvent.click(canvas.getByRole("button", { name: "Next JSON line" }));
    await expect(json.textContent).toContain('"code": "card_declined"');
    await expect(canvas.getByRole("region", { name: "JSON line" })).toHaveTextContent("14:06:43.112, traefik-6d8f9c7b5-kd8wm");
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("region", { name: "JSON line" })).toBeNull();
    await expect(canvas.getByRole("log")).toHaveFocus();
    await userEvent.keyboard("o");
    await expect(canvas.getByLabelText("Formatted line")).toHaveTextContent("{ not json }");
    await expect(canvas.getByText("Not valid JSON, shown as it is")).toBeVisible();
  },
};
