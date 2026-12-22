import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { Input } from "./Input";

// An input has no selected state, and no loading state: the form or dialog around it shows that.
const meta = {
  title: "Atoms/Input",
  component: Input,
  args: { placeholder: "payments-api" },
  render: (args) => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, width: 280, fontSize: 12 }}>
      Resource name
      <Input {...args} />
    </label>
  ),
} satisfies Meta<typeof Input>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    const input = canvas.getByRole("textbox", { name: "Resource name" });
    await userEvent.type(input, "payments-api");
    await expect(input).toHaveValue("payments-api");
    await expect(input.offsetHeight).toBe(28);
  },
};

/** A text area with the class of an input is as high as its rows. */
export const TextArea: Story = {
  render: () => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, width: 280, fontSize: 12 }}>
      Values
      <textarea className="input" rows={10} defaultValue={"replicas: 2\nimage:\n  tag: 1.18.3"} />
    </label>
  ),
  play: async ({ canvas }) => {
    // Ten lines of 12px at a line height of 1.5.
    await expect(canvas.getByRole("textbox", { name: "Values" }).clientHeight).toBeGreaterThanOrEqual(10 * 18);
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("textbox")).toHaveFocus();
  },
};

export const Disabled: Story = {
  args: { disabled: true, value: "payments-api", readOnly: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox")).toBeDisabled();
  },
};

export const WithError: Story = {
  args: { "aria-invalid": true, "aria-describedby": "name-error", defaultValue: "payments" },
  render: (args) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, width: 280, fontSize: 12 }}>
      <label htmlFor="name">Resource name</label>
      <Input id="name" {...args} />
      <span id="name-error" style={{ color: "var(--fail)" }}>
        Type payments-api to confirm
      </span>
    </div>
  ),
  play: async ({ canvas }) => {
    const input = canvas.getByRole("textbox", { name: "Resource name" });
    await expect(input).toBeInvalid();
    await expect(input).toHaveAccessibleDescription("Type payments-api to confirm");
  },
};
