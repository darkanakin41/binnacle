import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, spyOn, userEvent } from "storybook/test";
import { agedSince, Failure } from "./Failure";

// Sample data. ClusterOutage covers the sign-in that expired, with a first step of its own.
const AT = Date.UTC(2026, 10, 21, 12, 41, 0);
const meta = {
  title: "Molecules/Failure",
  component: Failure,
  args: { title: "Cannot list Deployments", error: "the API server did not answer in 10 s", onRetry: fn() },
} satisfies Meta<typeof Failure>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NothingShown: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Cannot list Deploymentsthe API server did not answer in 10 s");
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy error" }));
    await expect(write).toHaveBeenCalledWith(args.error);
    await expect(canvas.getByRole("status")).toHaveTextContent("Error copied");
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};

export const OldDataShown: Story = {
  args: { note: `Showing the list from ${agedSince(AT, AT + 2 * 60_000)}.` },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/^Showing the list from \d\d:41:00, 2 min old\.$/)).toBeVisible();
  },
};

/** A long error wraps, also in a narrow pane. */
export const LongError: Story = {
  args: { error: 'pods.metrics.k8s.io is forbidden: User "system:serviceaccount:payments:deployer" cannot list resource "pods" in API group "metrics.k8s.io" at the cluster scope' },
  decorators: [(Story) => <div style={{ width: 280 }}>{Story()}</div>],
  play: async ({ canvasElement }) => {
    const box = canvasElement.querySelector(".failure")!;
    await expect(box.scrollWidth).toBe(box.clientWidth);
  },
};
