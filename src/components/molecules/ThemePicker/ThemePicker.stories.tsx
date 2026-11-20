import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ThemePicker } from "./ThemePicker";

// The picker only reports the choice; the app applies and saves it, so the stories leave the page scheme alone.
const meta = {
  title: "Molecules/ThemePicker",
  component: ThemePicker,
  args: { value: "compass-dark", onChange: fn() },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <ThemePicker
        value={value}
        onChange={(v) => {
          setValue(v);
          args.onChange(v);
        }}
      />
    );
  },
} satisfies Meta<typeof ThemePicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("radio")).toHaveLength(8);
    await expect(canvas.getByRole("radio", { name: /^Compass dark/ })).toHaveAttribute("aria-checked", "true");
  },
};

export const System: Story = { args: { value: "system" } };

export const Chosen: Story = {
  play: async ({ canvas, args }) => {
    const beacon = canvas.getByRole("radio", { name: /Beacon light/ });
    await userEvent.click(beacon);
    await expect(args.onChange).toHaveBeenCalledWith("beacon-light");
    await expect(beacon).toHaveAttribute("aria-checked", "true");
    await expect(canvas.getByRole("radio", { name: /^Compass dark/ })).toHaveAttribute("aria-checked", "false");
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Keyboard: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("radio", { name: /^Compass dark/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    const light = canvas.getByRole("radio", { name: /^Compass light/ });
    await expect(light).toHaveFocus();
    await expect(light).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expect(args.onChange).toHaveBeenLastCalledWith("system");
    await userEvent.keyboard("{ArrowLeft}");
    await expect(canvas.getByRole("radio", { name: /Beacon light/ })).toHaveFocus();
  },
};
