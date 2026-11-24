import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { PermissionSummary } from "./PermissionSummary";

// Sample data: a read-only role in the payments namespace of a work cluster.
const meta = {
  title: "Molecules/PermissionSummary",
  component: PermissionSummary,
  args: {
    namespace: "payments",
    summary: {
      permissions: [
        { what: "Pods", verbs: "get, list, watch", allowed: true },
        { what: "Pod logs", verbs: "get", allowed: true },
        { what: "Shell (pods/exec)", verbs: "create", allowed: false },
        { what: "Port forward", verbs: "create", allowed: false },
        { what: "Deployments", verbs: "get, list, watch", allowed: true },
        { what: "Edit any resource", verbs: "patch, update", allowed: false },
        { what: "ConfigMaps", verbs: "get, list, watch", allowed: true },
        { what: "Secrets", verbs: "list", allowed: false },
      ],
      incomplete: false,
    },
    onSwitchNamespace: fn(),
  },
} satisfies Meta<typeof PermissionSummary>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ReadOnlyRole: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "What you can do in payments" })).toBeVisible();
    await expect(canvas.getByRole("row", { name: /^Secrets list/ })).toHaveTextContent("Not allowed");
    await expect(canvas.getByRole("row", { name: /^Pods get, list, watch/ })).toHaveTextContent("Allowed");
    await userEvent.click(canvas.getByRole("button", { name: "Switch namespace" }));
    await expect(args.onSwitchNamespace).toHaveBeenCalled();
  },
};

/** A webhook authorizer, as on EKS, does not list every rule. */
export const Incomplete: Story = {
  args: { summary: { ...meta.args.summary, incomplete: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/may be allowed more than this shows/)).toBeVisible();
  },
};
