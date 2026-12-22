import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ActionResult } from "./ActionResult";

// Sample data. A result has no loading state: it shows once the action answered.
const meta = {
  title: "Molecules/ActionResult",
  component: ActionResult,
  args: { status: "ok", title: "Restarted", at: new Date("2026-12-01T13:02:11Z"), onDismiss: fn() },
  decorators: [(Story) => <div style={{ width: 560 }}>{Story()}</div>],
} satisfies Meta<typeof ActionResult>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Done: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Restarted");
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(args.onDismiss).toHaveBeenCalledOnce();
  },
};

export const RollingOut: Story = {
  args: { status: "pend", title: "Applied as revision 42", children: "Rollout in progress: 1 of 2 updated.", progress: { value: 1, max: 2 } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("progressbar", { name: "Pods on the new revision" })).toHaveValue(1);
  },
};

export const Stuck: Story = {
  args: { status: "fail", title: "Applied as revision 42", children: 'Rollout stuck: ReplicaSet "web-5c7d4b9f6" has timed out progressing.', progress: { value: 0, max: 2 } },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Dismiss" })).toHaveFocus();
  },
};
