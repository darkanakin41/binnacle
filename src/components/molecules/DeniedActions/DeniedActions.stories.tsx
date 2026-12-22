import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, spyOn, userEvent } from "storybook/test";
import { denial } from "../../../access";
import { ActionButton } from "../ActionButton/ActionButton";
import { DeniedActions, type Denied } from "./DeniedActions";

// Sample data: a read-only user on a work cluster.
const may = (label: string, verb: string, subresource?: string): Denied => ({
  label,
  reasonId: `denied-${label}`,
  denial: denial("work-prod", { verb, group: "", plural: "pods", namespace: "payments", name: "api-7d9f", subresource }),
});
const DENIED = [may("Shell", "create", "exec"), may("Edit YAML", "update"), may("Port forward", "create", "portforward"), may("Delete", "delete")];

const meta = {
  title: "Molecules/DeniedActions",
  component: DeniedActions,
  args: { denied: DENIED, of: 5, namespace: "payments" },
  render: (args) => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <ActionButton denied={null} reasonId="">
        Logs
      </ActionButton>
      {args.denied.map(({ label, denial, reasonId }) => (
        <ActionButton key={label} denied={denial} reasonId={reasonId}>
          {label}
        </ActionButton>
      ))}
      <DeniedActions {...args} />
    </div>
  ),
} satisfies Meta<typeof DeniedActions>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Several: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText("Your role in payments denies 4 of 5 actions.")).toBeVisible();
    await expect(canvasElement.querySelector(".denied-actions")!.getBoundingClientRect().height).toBeLessThan(30);
    await expect(canvas.getByRole("button", { name: "Logs" })).toBeEnabled();
    const remove = canvas.getByRole("button", { name: "Delete" });
    await expect(remove).toBeDisabled();
    // The reason describes the button also while the details are closed.
    await expect(remove).toHaveAccessibleDescription("Your user on work-prod may not delete pods/api-7d9f in payments.");
    await expect(canvas.queryByText(/may not delete/)).not.toBeVisible();

    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy access request" }));
    await expect(write).toHaveBeenLastCalledWith(DENIED.map(({ denial }) => denial.request).join("\n\n"));
    await expect(canvas.getByRole("status")).toHaveTextContent("Access request copied");

    await userEvent.click(canvas.getByRole("button", { name: "Details", expanded: false }));
    await expect(canvas.getByText(/may not delete/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Copy command for Delete" }));
    await expect(write).toHaveBeenLastCalledWith("kubectl auth can-i delete pods/api-7d9f -n payments --context work-prod");
  },
};

export const One: Story = {
  args: { denied: DENIED.slice(3) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Your role in payments denies Delete.")).toBeVisible();
  },
};

/** The text is cut, never the ways out. */
export const Narrow: Story = {
  decorators: [(Story) => <div style={{ width: 320 }}>{Story()}</div>],
  play: async ({ canvas, canvasElement }) => {
    await expect(canvasElement.querySelector(".denied-actions")!.getBoundingClientRect().height).toBeLessThan(30);
    await expect(canvas.getByRole("button", { name: "Details" })).toBeVisible();
  },
};
