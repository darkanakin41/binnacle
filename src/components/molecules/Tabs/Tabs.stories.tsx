import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { Tabs } from "./Tabs";

const TABS = [
  { value: "overview", label: "Overview" },
  { value: "yaml", label: "YAML" },
];

// No disabled, loading or error state: every tab always opens its panel.
const meta = {
  title: "Molecules/Tabs",
  component: Tabs,
  args: { label: "Views", tabs: TABS, value: "overview", onChange: fn(), children: null },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <Tabs
        {...args}
        value={value}
        onChange={(v) => {
          setValue(v);
          args.onChange(v);
        }}
      >
        <p>The {value} panel</p>
      </Tabs>
    );
  },
} satisfies Meta<typeof Tabs<string>>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("tabpanel", { name: "Overview" })).toHaveTextContent("The overview panel");
  },
};

/** A count after a label, such as the events of an object. */
export const Count: Story = {
  args: { tabs: [...TABS, { value: "events", label: "Events", count: 3 }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Events 3" })).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "YAML" })).not.toHaveTextContent(/\d/);
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Chosen: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "YAML" }));
    await expect(args.onChange).toHaveBeenCalledWith("yaml");
    await expect(canvas.getByRole("tabpanel", { name: "YAML" })).toHaveTextContent("The yaml panel");
  },
};

export const Keyboard: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(args.onChange).toHaveBeenLastCalledWith("yaml");
    await expect(canvas.getByRole("tab", { name: "YAML" })).toHaveFocus();
    // The arrows wrap around.
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveFocus();
  },
};
