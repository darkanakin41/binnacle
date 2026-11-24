import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ProvenanceRules } from "./ProvenanceRules";

const meta = {
  title: "Organisms/ClusterSettings/ProvenanceRules",
  component: ProvenanceRules,
  args: {
    rules: [{ layer: "deployed", field: "label", key: "team", shows: "Team" }],
    onChange: fn(),
    builtIn: [{ layer: "deployed", field: "label", key: "app.kubernetes.io/managed-by", value: "Helm", shows: "Helm", confidence: "med" }],
  },
} satisfies Meta<typeof ProvenanceRules>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Settings > General: the global rules, editable, with no test as they belong to no cluster. */
export const Global: Story = {
  args: { source: "Global" },
  play: async ({ canvas, args }) => {
    const rows = canvas.getAllByRole("row").map((row) => row.textContent);
    await expect(rows[2]).toContain("label team");
    await expect(rows[2]).toContain("Global");
    await expect(canvas.queryByRole("form", { name: "Test against a resource" })).toBeNull();

    const add = within(canvas.getByRole("form", { name: "Add rule" }));
    await userEvent.type(add.getByLabelText("Key"), "owner");
    await userEvent.type(add.getByLabelText("Shows as"), "Owner");
    await userEvent.click(add.getByRole("button", { name: "Add rule" }));
    await expect(args.onChange).toHaveBeenLastCalledWith([args.rules[0], { layer: "deployed", field: "label", key: "owner", shows: "Owner", value: undefined }]);
  },
};
