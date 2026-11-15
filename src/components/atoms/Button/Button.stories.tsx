import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { Kbd } from "../Kbd/Kbd";
import { Button } from "./Button";

// A button has no selected state (FilterChips owns pressed buttons) and no error state of its own.
const meta = {
  title: "Atoms/Button",
  component: Button,
  args: { children: "Edit YAML", onClick: fn() },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit YAML" }));
    await expect(args.onClick).toHaveBeenCalledOnce();
  },
};

export const Variants: Story = {
  render: (args) => (
    <div style={{ display: "flex", gap: 8 }}>
      <Button {...args}>Default</Button>
      <Button {...args} variant="primary">
        Apply
      </Button>
      <Button {...args} variant="ghost">
        Cancel
      </Button>
      <Button {...args} variant="danger">
        Delete pod
      </Button>
    </div>
  ),
};

export const SmallWithShortcut: Story = {
  args: { size: "sm" },
  render: (args) => (
    <div style={{ display: "flex", gap: 8 }}>
      <Button {...args}>
        Logs<Kbd>l</Kbd>
      </Button>
      <Button {...args} variant="primary">
        Apply<Kbd>Ctrl S</Kbd>
      </Button>
    </div>
  ),
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button")).toHaveFocus();
  },
};

export const Disabled: Story = {
  args: { disabled: true },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button"), { pointerEventsCheck: 0 });
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};

export const Loading: Story = {
  args: { loading: true, variant: "primary", children: "Apply" },
  play: async ({ canvas, args }) => {
    const button = canvas.getByRole("button", { name: "Apply" });
    await expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button, { pointerEventsCheck: 0 });
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};
