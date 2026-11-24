import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { NoMetricsApi } from "./NoMetricsApi";

const meta = {
  title: "Molecules/NoMetricsApi",
  component: NoMetricsApi,
  args: { cluster: "work-staging", onSetUp: fn(), onHide: fn() },
} satisfies Meta<typeof NoMetricsApi>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("region", { name: "No metrics API" })).toHaveTextContent("No metrics API on work-staging.");
    await userEvent.click(canvas.getByRole("button", { name: "Set up metrics" }));
    await expect(args.onSetUp).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Hide columns" }));
    await expect(args.onHide).toHaveBeenCalled();
  },
};
