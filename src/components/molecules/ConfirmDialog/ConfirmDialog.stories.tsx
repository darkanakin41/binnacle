import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ConfirmDialog } from "./ConfirmDialog";

// Sample data. A dialog has no selected state.
const meta = {
  title: "Molecules/ConfirmDialog",
  component: ConfirmDialog,
  args: {
    open: true,
    title: "Delete pod open-webui-6c8d9b7f4-q7m2x?",
    where: (
      <span>
        Pod in <b>apps</b> on <b>homelab</b>
      </span>
    ),
    env: "DEV",
    children: "Its ReplicaSet creates a replacement pod. Logs of this pod are lost.",
    confirmLabel: "Delete pod",
    onConfirm: fn(),
    onCancel: fn(),
  },
} satisfies Meta<typeof ConfirmDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    const confirm = canvas.getByRole("button", { name: "Delete pod" });
    await expect(canvas.getByRole("dialog", { name: args.title })).toBeVisible();
    await expect(confirm).toHaveFocus();
    await userEvent.click(confirm);
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};

export const EscapeCancels: Story = {
  play: async ({ canvas, args }) => {
    // Synthetic key events do not reach the browser's own Escape handling, so fire the event it would send.
    canvas.getByRole("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    await expect(args.onCancel).toHaveBeenCalledOnce();
    await expect(args.onConfirm).not.toHaveBeenCalled();
    await expect(canvas.getByRole("dialog")).toBeVisible();
  },
};

const PRODUCTION = {
  title: "Restart deployment payments-api?",
  where: (
    <span>
      Deployment in <b>payments</b> on <b>work-prod</b>
    </span>
  ),
  env: "PROD",
  prod: true,
  children: "Pods are replaced one by one (rolling update, maxUnavailable 25%).",
  confirmLabel: "Restart",
  typeToConfirm: "payments-api",
};

export const ProductionTypeToConfirm: Story = {
  args: PRODUCTION,
  play: async ({ canvas, args }) => {
    const restart = canvas.getByRole("button", { name: "Restart" });
    await expect(canvas.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await expect(restart).toBeDisabled();
    await userEvent.type(canvas.getByRole("textbox", { name: "Type payments-api to confirm" }), "payments-api{Enter}");
    await expect(restart).toBeEnabled();
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};

export const Disabled: Story = {
  args: PRODUCTION,
  play: async ({ canvas, args }) => {
    await userEvent.type(canvas.getByRole("textbox"), "payments{Enter}");
    await expect(canvas.getByRole("button", { name: "Restart" })).toBeDisabled();
    await expect(args.onConfirm).not.toHaveBeenCalled();
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab({ shift: true });
    await expect(canvas.getByRole("button", { name: "Cancel" })).toHaveFocus();
  },
};

export const Loading: Story = {
  args: { busy: true },
  play: async ({ canvas, args }) => {
    const confirm = canvas.getByRole("button", { name: "Delete pod" });
    await expect(confirm).toHaveAttribute("aria-busy", "true");
    await userEvent.click(confirm, { pointerEventsCheck: 0 });
    await expect(args.onConfirm).not.toHaveBeenCalled();
  },
};

export const WithError: Story = {
  args: { error: "Forbidden: you cannot delete pods in apps." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Forbidden");
  },
};
