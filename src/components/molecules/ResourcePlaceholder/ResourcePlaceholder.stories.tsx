import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ResourcePlaceholder } from "./ResourcePlaceholder";

// Static text: it has no interactive state.
const meta = {
  title: "Molecules/ResourcePlaceholder",
  component: ResourcePlaceholder,
  args: {
    resource: { context: "homelab", group: "", kind: "Pod", namespace: "apps", name: "open-webui-6c8d9b7f4-q7m2x" },
  },
} satisfies Meta<typeof ResourcePlaceholder>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Namespaced: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement).toHaveTextContent("Pod open-webui-6c8d9b7f4-q7m2x in apps on homelab.");
  },
};

export const ClusterScoped: Story = {
  args: { resource: { context: "homelab", group: "", kind: "Node", namespace: "", name: "k3s-server-0" } },
  play: async ({ canvasElement }) => {
    await expect(canvasElement).toHaveTextContent("Node k3s-server-0 on homelab.");
  },
};
