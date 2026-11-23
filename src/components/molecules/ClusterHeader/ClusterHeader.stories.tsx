import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ClusterHeader } from "./ClusterHeader";

const meta = {
  title: "Molecules/ClusterHeader",
  component: ClusterHeader,
  args: { name: "homelab", distribution: "k3s", version: "v1.31.4" },
  // As wide as the sidebar under it.
  decorators: [(Story) => <div style={{ width: 232, display: "flex", flexDirection: "column" }}><Story /></div>],
} satisfies Meta<typeof ClusterHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".cluster-header")).toHaveTextContent("Cluster homelab k3s v1.31.4");
  },
};

/** Before the first connection answered, Home has no version yet. */
export const NoVersion: Story = {
  args: { distribution: undefined, version: undefined },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".cluster-header")).toHaveTextContent(/^Cluster homelab $/);
  },
};

/** A long name is cut, and its title keeps it whole. */
export const LongName: Story = {
  args: { name: "arn:aws:eks:eu-west-1:123456789012:cluster/platform-production" },
  play: async ({ canvasElement }) => {
    const header = canvasElement.querySelector<HTMLElement>(".cluster-header")!;
    await expect(header.scrollWidth).toBeGreaterThan(header.clientWidth);
    await expect(header.clientWidth).toBeLessThanOrEqual(232);
    await expect(header.title).toContain("platform-production k3s v1.31.4");
  },
};
