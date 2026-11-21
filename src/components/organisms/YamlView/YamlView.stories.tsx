import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, spyOn, userEvent, waitFor } from "storybook/test";
import { YamlView } from "./YamlView";

// A large pod: 40 containers with 25 variables each, about 3,000 lines of YAML.
const containers = Array.from({ length: 40 }, (_, c) => ({
  name: `worker-${c}`,
  image: `ghcr.io/example/worker:v1.${c}`,
  env: Array.from({ length: 25 }, (_, e) => ({ name: `SETTING_${e}`, value: `value-${c}-${e}` })),
  resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "256Mi" } },
}));
const POD = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "batch-6c8d9b7f4-q7m2x",
    namespace: "apps",
    annotations: { "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify({ spec: { containers: containers.slice(0, 3) } }) },
  },
  spec: { nodeName: "k3s-w-2", containers },
  status: { phase: "Running", podIP: "10.42.2.118" },
};

// Read-only: no disabled or error state. The copy reports a failure, covered below.
const meta = {
  title: "Organisms/YamlView",
  component: YamlView,
  args: { object: POD, label: "YAML of Pod batch-6c8d9b7f4-q7m2x" },
  decorators: [(Story) => <div style={{ width: 560, height: 480, display: "flex" }}>{Story()}</div>],
} satisfies Meta<typeof YamlView>;
export default meta;
type Story = StoryObj<typeof meta>;

const editor = (canvasElement: HTMLElement) => canvasElement.querySelector<HTMLElement>(".cm-content")!;

export const LargeObject: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("textbox", { name: "YAML of Pod batch-6c8d9b7f4-q7m2x" })).toHaveAttribute("aria-readonly", "true");
    await expect(canvas.getByText("apiVersion")).toBeVisible();
    // Only the lines in view are drawn, so the last container is not in the page yet.
    await expect(canvas.queryByText("worker-39")).toBeNull();
    // The long annotation stays on one line.
    await expect(editor(canvasElement).textContent).toContain('last-applied-configuration: \'{"spec"');
  },
};

export const ReadOnly: Story = {
  play: async ({ canvasElement }) => {
    const content = editor(canvasElement);
    await userEvent.click(content);
    await userEvent.keyboard("typed");
    await expect(content.textContent).not.toContain("typed");
  },
};

export const Search: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(editor(canvasElement));
    await userEvent.keyboard("{Control>}f{/Control}");
    const field = await canvas.findByRole("textbox", { name: "Find" });
    await expect(field).toHaveFocus();
    await userEvent.type(field, "worker-39");
    await userEvent.click(canvas.getByRole("button", { name: "next" }));
    // Going to the match scrolls the last container into view.
    await waitFor(() => expect(editor(canvasElement).textContent).toContain("name: worker-39"));
  },
};

export const Fold: Story = {
  play: async ({ canvas, canvasElement }) => {
    const lines = () => editor(canvasElement).textContent!;
    await expect(lines()).toContain("namespace: apps");
    // The first foldable line is `metadata:`.
    await userEvent.click(canvas.getAllByTitle("Fold line")[0]);
    await waitFor(() => expect(lines()).not.toContain("namespace: apps"));
    await expect(canvas.getByLabelText("folded code")).toBeVisible();
  },
};

export const Copy: Story = {
  play: async ({ canvas }) => {
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(canvas.getByRole("button", { name: "Copy" }));
    await expect(write).toHaveBeenCalledWith(expect.stringMatching(/^apiVersion: v1\nkind: Pod\n/));
    await expect(canvas.getByRole("status")).toHaveTextContent("Copied");
  },
};

export const CopyFailed: Story = {
  play: async ({ canvas }) => {
    spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await userEvent.click(canvas.getByRole("button", { name: "Copy" }));
    await expect(canvas.getByRole("status")).toHaveTextContent("Copy failed");
  },
};
