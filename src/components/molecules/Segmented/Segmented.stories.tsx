import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { Segmented } from "./Segmented";

const OPTIONS = [
  { value: "auto", label: "By context name" },
  { value: "production", label: "Production" },
  { value: "development", label: "Development" },
];

// It has no disabled, loading or error state: every option is always a valid choice.
const meta = {
  title: "Molecules/Segmented",
  component: Segmented,
  args: { label: "Environment", options: OPTIONS, value: "auto", onChange: fn() },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <Segmented
        {...args}
        value={value}
        onChange={(v) => {
          setValue(v);
          args.onChange(v);
        }}
      />
    );
  },
} satisfies Meta<typeof Segmented<string>>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("radiogroup", { name: "Environment" })).toBeVisible();
    await expect(canvas.getByRole("radio", { name: "By context name" })).toBeChecked();
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Chosen: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByText("Development"));
    await expect(args.onChange).toHaveBeenCalledWith("development");
    await expect(canvas.getByRole("radio", { name: "Development" })).toBeChecked();
  },
};

export const Keyboard: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("radio", { name: "By context name" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(args.onChange).toHaveBeenLastCalledWith("production");
  },
};
