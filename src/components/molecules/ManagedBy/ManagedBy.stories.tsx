import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ManagedBy } from "./ManagedBy";

// Sample data. Owner links are never selected or disabled, and the block has no loading or error state:
// a guess it cannot make shows as "None found" or Low confidence.
const meta = {
  title: "Molecules/ManagedBy",
  component: ManagedBy,
  args: {
    onOpen: fn(),
    rows: [
      {
        term: "Managed by",
        chain: [
          { kind: "RS", name: "6c8d9b7f4" },
          { kind: "Deploy", name: "open-webui" },
        ],
        confidence: "high",
        source: "ownerReference",
      },
      { term: "Deployed by", chain: [{ kind: "App", name: "open-webui" }], confidence: "med", source: "argocd tracking-id" },
    ],
  },
  decorators: [(Story) => <div style={{ width: 520 }}>{Story()}</div>],
} satisfies Meta<typeof ManagedBy>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Deploy open-webui" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ kind: "Deploy", name: "open-webui" });
  },
};

export const LowConfidence: Story = {
  args: {
    rows: [{ term: "Deployed by", chain: [{ kind: "Helm", name: "grafana" }], confidence: "low", source: "label app.kubernetes.io/managed-by" }],
  },
};

export const NoOwner: Story = {
  args: { rows: [{ term: "Managed by", chain: [], confidence: "high", source: "no ownerReference" }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("None found")).toBeVisible();
  },
};

export const DeployedByHelm: Story = {
  args: {
    rows: [
      { term: "Managed by", chain: [], confidence: "high", source: "no ownerReference" },
      { term: "Deployed by", chain: [{ kind: "Helm", name: "grafana" }], confidence: "med", source: "annotation meta.helm.sh/release-name", plain: true },
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("grafana")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

export const LastWrittenBy: Story = {
  args: {
    rows: [
      { term: "Managed by", chain: [], confidence: "high", source: "no ownerReference" },
      { term: "Last written by", chain: [{ kind: "", name: "kustomize-controller" }], confidence: "low", source: "managedFields", plain: true },
    ],
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "RS 6c8d9b7f4" })).toHaveFocus();
  },
};
