import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, spyOn, userEvent } from "storybook/test";
import { denial } from "../../../access";
import { AccessDenied } from "./AccessDenied";

// Sample data: a read-only user on a work cluster.
const meta = {
  title: "Molecules/AccessDenied",
  component: AccessDenied,
  args: { denial: denial("work-prod", { verb: "delete", group: "", plural: "pods", namespace: "payments", name: "api-7d9f" }) },
} satisfies Meta<typeof AccessDenied>;
export default meta;
type Story = StoryObj<typeof meta>;

export const UnderAnAction: Story = {
  play: async ({ canvas, args }) => {
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy access request" }));
    await expect(write).toHaveBeenCalledWith(args.denial.request);
    await expect(canvas.getByRole("status")).toHaveTextContent("Access request copied");
  },
};

export const LockedKind: Story = {
  args: {
    title: "You cannot list Secrets in payments",
    denial: denial("work-prod", { verb: "list", group: "", plural: "secrets", namespace: "payments" }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "You cannot list Secrets in payments" })).toBeVisible();
    await expect(canvas.getByText("kubectl auth can-i list secrets -n payments --context work-prod")).toBeVisible();
  },
};
