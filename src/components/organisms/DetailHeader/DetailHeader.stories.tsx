import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { Button } from "../../atoms/Button/Button";
import { Kbd } from "../../atoms/Kbd/Kbd";
import { ManagedBy } from "../../molecules/ManagedBy/ManagedBy";
import { DetailHeader } from "./DetailHeader";

// Sample data. A header has no selected state; hover, focus and disabled belong to its actions.
const onAction = fn();

const actions = (canShell = true) => (
  <>
    <Button size="sm" onClick={() => onAction("logs")}>
      Logs<Kbd>l</Kbd>
    </Button>
    <Button size="sm" disabled={!canShell} title={canShell ? undefined : "You cannot exec into pods in apps"}>
      Shell<Kbd>s</Kbd>
    </Button>
    <Button size="sm">
      Edit YAML<Kbd>e</Kbd>
    </Button>
    <Button size="sm" variant="danger" aria-label="Delete pod (Ctrl D)" title="Delete pod (Ctrl D)">
      <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </Button>
  </>
);

const meta = {
  title: "Organisms/DetailHeader",
  component: DetailHeader,
  args: {
    kind: "Pod",
    name: "open-webui-6c8d9b7f4-q7m2x",
    status: "fail",
    reason: "CrashLoopBackOff",
    meta: ["apps", "k3s-w-2", "10.42.2.118", "created 3d ago"],
    provenance: (
      <ManagedBy
        onOpen={fn()}
        rows={[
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
        ]}
      />
    ),
    actions: actions(),
  },
  decorators: [(Story) => <div style={{ width: 560 }}>{Story()}</div>],
} satisfies Meta<typeof DetailHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Failing: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 2 })).toHaveTextContent("open-webui-6c8d9b7f4-q7m2x");
    await expect(canvas.getByText("CrashLoopBackOff")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Logs l" }));
    await expect(onAction).toHaveBeenCalledWith("logs");
  },
};

export const Running: Story = { args: { status: "ok", reason: undefined } };

export const Loading: Story = {
  args: { loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("banner")).toHaveAttribute("aria-busy", "true");
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

export const ActionDisabled: Story = {
  args: { actions: actions(false) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Shell s" })).toBeDisabled();
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "RS 6c8d9b7f4" })).toHaveFocus();
  },
};

export const LongName: Story = {
  args: { name: "kube-prometheus-stack-prometheus-node-exporter-very-long-generated-name-x7k2p" },
  play: async ({ canvas }) => {
    const h2 = canvas.getByRole("heading", { level: 2 });
    await expect(h2.scrollWidth).toBeGreaterThan(h2.clientWidth);
  },
};
