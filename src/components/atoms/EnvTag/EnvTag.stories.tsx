import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { EnvTag } from "./EnvTag";

// A tag is static text: it has no hover, selected, focus, disabled, loading or error state.
const meta = { title: "Atoms/EnvTag", component: EnvTag, args: { environment: "production" } } satisfies Meta<typeof EnvTag>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EveryEnvironment: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8 }}>
      <EnvTag environment="production" />
      <EnvTag environment="staging" />
      <EnvTag environment="integration" />
      <EnvTag environment="development" />
      <EnvTag environment="none" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("div")).toHaveTextContent("PRODSTGINTDEV");
  },
};
