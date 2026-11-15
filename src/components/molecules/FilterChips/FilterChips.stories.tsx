import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { FilterChips, type FilterChip } from "./FilterChips";

// Sample data. Chips have no loading or error state: the counts come from the list they filter, which shows those.
const STATUS_OPTIONS: FilterChip[] = [
  { value: "all", label: "All", count: 64 },
  { value: "fail", label: "Failing", count: 1, status: "fail" },
  { value: "pend", label: "Pending", count: 1, status: "pend" },
  { value: "term", label: "Terminating", count: 1, status: "term" },
  { value: "unk", label: "Unknown", count: 1, status: "unk" },
];

const meta = {
  title: "Molecules/FilterChips",
  component: FilterChips,
  args: { label: "Status", options: STATUS_OPTIONS, value: "all", onChange: fn() },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <FilterChips
        {...args}
        value={value}
        onChange={(v) => {
          setValue(v);
          args.onChange(v);
        }}
      />
    );
  },
} satisfies Meta<typeof FilterChips>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Selected: Story = {
  play: async ({ canvas, args }) => {
    const failing = canvas.getByRole("button", { name: "Failing 1" });
    await userEvent.click(failing);
    await expect(args.onChange).toHaveBeenCalledWith("fail");
    await expect(failing).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByRole("button", { name: "All 64" })).toHaveAttribute("aria-pressed", "false");
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "All 64" })).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("button", { name: "Failing 1" })).toHaveAttribute("aria-pressed", "true");
  },
};

export const Disabled: Story = {
  args: {
    options: STATUS_OPTIONS.map((o) => (o.value === "term" ? { ...o, count: 0, disabled: true } : o)),
  },
  play: async ({ canvas, args }) => {
    const terminating = canvas.getByRole("button", { name: "Terminating 0" });
    await expect(terminating).toBeDisabled();
    await userEvent.click(terminating, { pointerEventsCheck: 0 });
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};
