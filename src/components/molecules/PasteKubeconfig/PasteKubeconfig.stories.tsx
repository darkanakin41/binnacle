import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { PasteKubeconfig } from "./PasteKubeconfig";

const KUBECONFIG = "apiVersion: v1\nkind: Config\ncontexts: [{ name: lab, context: { cluster: c, user: u } }]";

const meta = {
  title: "Molecules/PasteKubeconfig",
  component: PasteKubeconfig,
  args: { onCheck: fn(async () => ({ contexts: ["lab"], commands: [{ user: "u", command: "aws eks get-token" }] })), onAdd: fn(async () => {}), onCancel: fn() },
} satisfies Meta<typeof PasteKubeconfig>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing is saved before the user sees what it adds and confirms. */
export const CheckThenSave: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("button", { name: "Check" })).toBeDisabled();
    // Typed in one go: userEvent.type reads braces as keys.
    await userEvent.click(canvas.getByRole("textbox", { name: "Kubeconfig" }));
    await userEvent.paste(KUBECONFIG);
    await userEvent.click(canvas.getByRole("button", { name: "Check" }));
    await expect(args.onCheck).toHaveBeenCalledWith(KUBECONFIG);
    await expect(await canvas.findByRole("status")).toHaveTextContent("Adds the context lab.");
    await expect(canvas.getByRole("list")).toHaveTextContent("aws eks get-token");
    await expect(args.onAdd).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Save and add" }));
    await expect(args.onAdd).toHaveBeenCalledWith(KUBECONFIG);
  },
};

export const NotAKubeconfig: Story = {
  args: { onCheck: fn(async () => Promise.reject("Not a kubeconfig: it has no context.")) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "Kubeconfig" }));
    await userEvent.paste("hello");
    await userEvent.click(canvas.getByRole("button", { name: "Check" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Not a kubeconfig: it has no context.");
    await expect(canvas.queryByRole("button", { name: "Save and add" })).toBeNull();
  },
};
