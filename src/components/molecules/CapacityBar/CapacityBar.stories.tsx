import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { formatCpu } from "../../../metrics";
import { CapacityBar } from "./CapacityBar";

const meta = {
  title: "Molecules/CapacityBar",
  component: CapacityBar,
  args: { label: "CPU", capacity: { used: 3.5, requested: 5.2, allocatable: 7.8 }, format: formatCpu, unit: " cores" },
  decorators: [(Story) => <div style={{ width: 360 }}>{Story()}</div>],
} satisfies Meta<typeof CapacityBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("img", { name: "CPU: used 3.5, requested 5.2, allocatable 7.8 cores" })).toBeVisible();
    await expect(canvasElement.querySelector(".mono")).toHaveTextContent("3.5 used · 5.2 requested · 7.8 cores");
  },
};

/** Without the metrics API: the requests only. */
export const RequestsOnly: Story = {
  args: { capacity: { used: null, requested: 5.2, allocatable: 7.8 } },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("i.used")).toBeNull();
    await expect(canvasElement.querySelector(".mono")).toHaveTextContent("5.2 requested · 7.8 cores");
  },
};
