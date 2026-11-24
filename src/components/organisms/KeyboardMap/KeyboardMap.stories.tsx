import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { KEYMAP } from "../../../keyboard/keys";
import { KeyboardMap } from "./KeyboardMap";

// A static reference: it has no selected, disabled, loading or error state.
const meta = {
  title: "Organisms/KeyboardMap",
  component: KeyboardMap,
  args: { groups: KEYMAP, onClose: fn() },
} satisfies Meta<typeof KeyboardMap>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    // Focus moves to the map when it opens, so a screen reader announces it and arrow keys scroll it.
    await expect(canvas.getByRole("heading", { level: 1, name: "Keyboard map" })).toHaveFocus();
    await expect(canvas.getByRole("heading", { level: 2, name: "Anywhere" })).toBeVisible();
    await expect(canvas.getByText("Previous area")).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 2, name: "Logs" })).toBeVisible();
  },
};

export const Close: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Close keyboard map" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};

/** A page of the settings: no Close button, and the note it is given under the heading. */
export const InSettings: Story = {
  args: { onClose: undefined, children: <p>The keys cannot be changed yet.</p> },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("The keys cannot be changed yet.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Close keyboard map" })).toBeNull();
  },
};
