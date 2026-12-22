import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, spyOn, userEvent } from "storybook/test";
import { denial } from "../../../access";
import { AccessDenied } from "./AccessDenied";

// Sample data: a read-only user on a work cluster.
const meta = {
  title: "Molecules/AccessDenied",
  component: AccessDenied,
  args: {
    title: "You cannot list Secrets in payments",
    denial: denial("work-prod", { verb: "list", group: "", plural: "secrets", namespace: "payments" }),
  },
} satisfies Meta<typeof AccessDenied>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LockedKind: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "You cannot list Secrets in payments" })).toBeVisible();
    await expect(canvas.getByText("kubectl auth can-i list secrets -n payments --context work-prod")).toBeVisible();
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy access request" }));
    await expect(write).toHaveBeenCalledWith(args.denial.request);
    await expect(canvas.getByRole("status")).toHaveTextContent("Access request copied");
  },
};
