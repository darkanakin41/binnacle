import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { LockIcon } from "./LockIcon";

const meta = { title: "Atoms/LockIcon", component: LockIcon } satisfies Meta<typeof LockIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Beside a text that says it. */
export const Decorative: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("img")).toBeNull();
  },
};

export const Labelled: Story = {
  args: { label: "no access" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "no access" })).toBeVisible();
  },
};
