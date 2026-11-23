import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { formatMemory } from "../../../metrics";
import { UsageMeter } from "./UsageMeter";

const MI = 2 ** 20;

const meta = {
  title: "Molecules/UsageMeter",
  component: UsageMeter,
  args: { value: 300 * MI, limit: 1024 * MI, format: formatMemory },
  decorators: [(Story) => <div style={{ width: 128 }}>{Story()}</div>],
} satisfies Meta<typeof UsageMeter>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".usage")).toHaveTextContent("300Mi29%");
  },
};

export const Warning: Story = {
  args: { value: 840 * MI },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".usage.warn")).toHaveTextContent("82%");
  },
};

export const Hot: Story = {
  args: { value: 1000 * MI },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".usage.hot")).toHaveTextContent("98%");
  },
};

export const NoLimit: Story = {
  args: { limit: null },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".nolimit")).not.toBeNull();
  },
};

export const NoMetrics: Story = {
  args: { value: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.getByTitle("No metrics")).toHaveTextContent("—");
  },
};
