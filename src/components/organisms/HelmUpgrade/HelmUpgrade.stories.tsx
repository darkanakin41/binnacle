import type { Meta, StoryObj } from "@storybook/react-vite";
import { EditorView } from "@codemirror/view";
import { expect, fn, userEvent } from "storybook/test";
import { HelmUpgrade } from "./HelmUpgrade";

// Sample data: an Argo CD release and the repository its chart comes from.
const VALUES = "server:\n  replicas: 2\nredis-ha:\n  enabled: false\n";
const ARGO = { name: "argo", url: "https://argoproj.github.io/argo-helm", versions: ["8.5.0", "8.4.2", "8.3.1"] };

const meta = {
  title: "Organisms/HelmUpgrade",
  component: HelmUpgrade,
  args: {
    name: "argocd",
    namespace: "argocd",
    now: { revision: 7, updated: "2026-11-20T09:12:44Z", status: "deployed", chart: "argo-cd-8.3.1", appVersion: "v3.1.4", description: "Upgrade complete" },
    values: VALUES,
    sources: [ARGO],
    onUpgrade: fn(),
    onClose: fn(),
  },
  decorators: [(Story) => <div style={{ height: 480, display: "flex", flexDirection: "column" }}>{Story()}</div>],
} satisfies Meta<typeof HelmUpgrade>;
export default meta;
type Story = StoryObj<typeof meta>;

function change(field: HTMLElement, from: string, to: string) {
  const view = EditorView.findFromDOM(field)!;
  const at = view.state.doc.toString().indexOf(from);
  view.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
}

/** The new values are edited beside the ones the release has now. */
export const NewValues: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    const edited = await canvas.findByRole("textbox", { name: "Values of argocd, New values" }, { timeout: 10_000 });
    await expect(edited).toHaveFocus();
    await expect(canvas.getByRole("textbox", { name: "Values of argocd, Values now" })).toHaveAttribute("aria-readonly", "true");
    await expect(canvas.getByText("Becomes revision 8. You can roll back to 7.")).toBeVisible();
    change(edited, "replicas: 2", "replicas: 3");
    await expect(canvasElement.querySelectorAll(".cm-changedLine")).toHaveLength(2);
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Version" }), "8.4.2");
    await userEvent.click(canvas.getByRole("button", { name: "Upgrade release" }));
    await expect(args.onUpgrade).toHaveBeenCalledWith({ source: ARGO, chart: "argo-cd", version: "8.4.2", values: VALUES.replace("2", "3") });

    // Changed values ask before they are lost.
    await userEvent.click(canvas.getByRole("button", { name: "Close" }));
    await expect(args.onClose).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Discard" }));
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** No repository holds the chart: the user names it, as helm takes it. */
export const NoRepository: Story = {
  args: { sources: [] },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Upgrade release" }));
    await expect(canvas.getByText("Enter the chart to upgrade to.")).toBeVisible();
    await userEvent.type(canvas.getByRole("textbox", { name: "Chart" }), "oci://ghcr.io/argoproj/argo-helm/argo-cd");
    await userEvent.click(canvas.getByRole("button", { name: "Upgrade release" }));
    await expect(args.onUpgrade).toHaveBeenCalledWith({ chart: "oci://ghcr.io/argoproj/argo-helm/argo-cd", version: "", values: VALUES });
  },
};

export const LookingForTheChart: Story = {
  args: { sources: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Looking for argo-cd in the chart repositories...")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Upgrade release" })).toBeDisabled();
  },
};

/** The cluster went down meanwhile: the new values stay, and nothing runs. */
export const ReadOnly: Story = {
  args: { onUpgrade: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Upgrade release" })).toBeDisabled();
  },
};
