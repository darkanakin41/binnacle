import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { SidebarGroup } from "./SidebarGroup";

// Sample data. Items are never disabled: a locked kind still opens, to say why the user cannot list it.
// Counts arrive with the list they count, so the group has no loading or error state of its own.
const CUBE = (
  <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5zM2.5 5 8 8.2 13.5 5M8 8.2v6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

const meta = {
  title: "Organisms/SidebarGroup",
  component: SidebarGroup,
  args: {
    title: "Workloads",
    icon: CUBE,
    expanded: true,
    currentId: "pods",
    problems: { status: "fail", count: 3 },
    items: [
      { id: "pods", label: "Pods", problems: { status: "fail", count: 3 } },
      { id: "deployments", label: "Deployments", count: 31 },
      { id: "statefulsets", label: "StatefulSets", count: 6 },
      { id: "daemonsets", label: "DaemonSets", count: 5 },
      { id: "secrets", label: "Secrets", locked: true },
    ],
    onToggle: fn(),
    onSelect: fn(),
  },
  render: function Render(args) {
    const [expanded, setExpanded] = useState(args.expanded);
    const [current, setCurrent] = useState(args.currentId);
    return (
      <SidebarGroup
        {...args}
        expanded={expanded}
        currentId={current}
        onToggle={() => {
          setExpanded(!expanded);
          args.onToggle();
        }}
        onSelect={(id) => {
          setCurrent(id);
          args.onSelect(id);
        }}
      />
    );
  },
  decorators: [
    (Story) => <nav aria-label="Resources" style={{ width: 232, padding: 8, background: "var(--bg0)" }}>{Story()}</nav>,
  ],
} satisfies Meta<typeof SidebarGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Pods Failed 3" })).toHaveAttribute("aria-current", "page");
    await expect(canvas.getByRole("button", { name: "Secrets no access" })).toBeVisible();
  },
};

export const Collapsed: Story = {
  args: { expanded: false },
  play: async ({ canvas, args }) => {
    const head = canvas.getByRole("button", { name: "Workloads Failed 3" });
    await expect(canvas.queryByRole("button", { name: /Deployments/ })).toBeNull();
    await userEvent.click(head);
    await expect(args.onToggle).toHaveBeenCalledOnce();
    await expect(head).toHaveAttribute("aria-expanded", "true");
    await expect(canvas.getByRole("button", { name: "Deployments 31" })).toBeVisible();
  },
};

export const Selected: Story = {
  play: async ({ canvas, args }) => {
    const deployments = canvas.getByRole("button", { name: "Deployments 31" });
    await userEvent.click(deployments);
    await expect(args.onSelect).toHaveBeenCalledWith("deployments");
    await expect(deployments).toHaveAttribute("aria-current", "page");
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Focus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: /^Workloads/ })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("button", { name: /^Workloads/ })).toHaveAttribute("aria-expanded", "false");
  },
};

export const LongNames: Story = {
  args: {
    items: [
      { id: "a", label: "CertificateSigningRequests", count: 1204 },
      { id: "b", label: "ValidatingAdmissionPolicyBindings", count: 3 },
    ],
  },
};
