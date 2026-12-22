import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import type { OpenShell } from "./ShellView";
import { ShellView } from "./ShellView";

const encode = (text: string) => new TextEncoder().encode(text);

/** A shell that echoes the keys after a prompt. */
const echo: OpenShell = async (_container, _columns, _rows, output) => {
  output(encode("web-1:/# "));
  return { keys: (keys) => output(encode(keys === "\r" ? "\r\nweb-1:/# " : keys)), resize: fn(), close: fn() };
};

const meta = {
  title: "Organisms/ShellView",
  component: ShellView,
  args: { label: "pod/web-1", containers: ["web"], open: echo },
  decorators: [
    (Story) => (
      <div style={{ height: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ShellView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText("Connected")).toBeVisible();
    await userEvent.keyboard("ls");
    await waitFor(() => expect(canvasElement.querySelector(".xterm-rows")?.textContent).toContain("web-1:/# ls"));
  },
};

export const Ended: Story = {
  args: {
    containers: ["web", "sidecar"],
    open: async (_container, _columns, _rows, _output, ended) => {
      ended("command terminated with non-zero exit code: 137");
      return { keys: fn(), resize: fn(), close: fn() };
    },
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Ended: command terminated with non-zero exit code: 137")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Reconnect" })).toBeEnabled();
    await expect(canvas.getByRole("combobox", { name: "Container" })).toHaveValue("web");
  },
};

const BURST = 200;

/** A shell that prints a burst, each chunk only once the terminal drew the one before it. */
export const Burst: Story = {
  args: {
    open: async (_container, _columns, _rows, output) => {
      const print = (chunk: number) =>
        output(encode(`${`${chunk} `.repeat(4000)}\r\n${chunk} of ${BURST} drawn\r\n`), () => chunk < BURST && print(chunk + 1));
      print(1);
      return { keys: fn(), resize: fn(), close: fn() };
    },
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector(".xterm-rows")?.textContent).toContain(`${BURST} of ${BURST} drawn`), { timeout: 10_000 });
  },
};
