import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { STATUS, type Status } from "../../../theme/status";
import { Table, type Column } from "./Table";

// Sample data. Rows are never disabled: a row the user cannot open still opens to say why.
type Pod = { name: string; ns: string; status: Status; reason: string; ready: string; restarts: number; age: string };

const PODS: Pod[] = [
  { name: "open-webui-6c8d9b7f4-q7m2x", ns: "apps", status: "fail", reason: "CrashLoopBackOff", ready: "1/2", restarts: 14, age: "3d" },
  { name: "plex-transcode-5f7b8c9d6-hx4lp", ns: "apps", status: "pend", reason: "Pending", ready: "0/1", restarts: 0, age: "6m" },
  { name: "paperless-ngx-7d9f6c5b8-2wq9z", ns: "apps", status: "term", reason: "Terminating", ready: "1/1", restarts: 0, age: "12d" },
  { name: "grafana-5b6c7d8e9f-abcde", ns: "monitoring", status: "ok", reason: "Running", ready: "1/1", restarts: 0, age: "21d" },
];

const COLUMNS: Column<Pod>[] = [
  {
    key: "status",
    header: "Status",
    width: 168,
    render: (p) => (
      <span style={{ color: STATUS[p.status].color, fontWeight: 500, display: "inline-flex", gap: 6, alignItems: "center" }}>
        <StatusIcon status={p.status} />
        {p.reason}
      </span>
    ),
  },
  { key: "name", header: "Name", name: true, render: (p) => p.name },
  { key: "ns", header: "Namespace", width: 112, render: (p) => p.ns },
  { key: "ready", header: "Ready", width: 64, numeric: true, render: (p) => p.ready },
  { key: "restarts", header: "Restarts", width: 80, numeric: true, render: (p) => p.restarts },
  { key: "age", header: "Age", width: 56, numeric: true, render: (p) => p.age },
];

const meta = {
  title: "Organisms/Table",
  component: Table<Pod>,
  args: {
    label: "Pods",
    columns: COLUMNS,
    rows: PODS,
    rowKey: (p: Pod) => p.name,
    onSelect: fn(),
    empty: "No pods in this namespace.",
  },
  render: function Render(args) {
    const [selected, setSelected] = useState(args.selectedKey);
    return (
      <Table
        {...args}
        selectedKey={selected}
        onSelect={(key) => {
          setSelected(key);
          args.onSelect(key);
        }}
      />
    );
  },
} satisfies Meta<typeof Table<Pod>>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Selected: Story = {
  play: async ({ canvas, args }) => {
    const row = canvas.getByRole("row", { name: /grafana/ });
    await userEvent.click(row);
    await expect(args.onSelect).toHaveBeenCalledWith("grafana-5b6c7d8e9f-abcde");
    await expect(row).toHaveAttribute("aria-selected", "true");
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: "tbody tr:nth-child(2)" } } };

export const Focus: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("row", { name: /open-webui/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    const pending = canvas.getByRole("row", { name: /plex-transcode/ });
    await expect(pending).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("plex-transcode-5f7b8c9d6-hx4lp");
    await expect(pending).toHaveAttribute("aria-selected", "true");
  },
};

/** j and k move the row cursor like the arrows, g g goes to the first row and G to the last. */
export const VimKeys: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await userEvent.keyboard("jj");
    await expect(canvas.getByRole("row", { name: /paperless-ngx/ })).toHaveFocus();
    await userEvent.keyboard("k");
    await expect(canvas.getByRole("row", { name: /plex-transcode/ })).toHaveFocus();
    await userEvent.keyboard("G");
    await expect(canvas.getByRole("row", { name: /grafana/ })).toHaveFocus();
    // One g does nothing; the second goes to the top.
    await userEvent.keyboard("g");
    await expect(canvas.getByRole("row", { name: /grafana/ })).toHaveFocus();
    await userEvent.keyboard("g");
    await expect(canvas.getByRole("row", { name: /open-webui/ })).toHaveFocus();
  },
};

export const Loading: Story = {
  args: { loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("grid")).toHaveAttribute("aria-busy", "true");
  },
};

export const Empty: Story = {
  args: { rows: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No pods in this namespace.")).toBeVisible();
  },
};

export const WithError: Story = {
  args: { error: "Could not list pods: the API server did not answer in 10 s." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("did not answer");
  },
};

export const ManyRowsLongNames: Story = {
  args: {
    rows: Array.from({ length: 40 }, (_, i) => ({
      ...PODS[i % PODS.length],
      name: `${PODS[i % PODS.length].name}-with-a-very-long-generated-suffix-${i}`,
    })),
  },
  decorators: [(Story) => <div style={{ width: 720 }}>{Story()}</div>],
};
