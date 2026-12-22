import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { IdentityPicker, type Identity, type Impersonation } from "../../molecules/IdentityPicker/IdentityPicker";
import { LayoutPicker, type NamedLayout } from "../../molecules/LayoutPicker/LayoutPicker";
import { NamespacePicker } from "../../molecules/NamespacePicker/NamespacePicker";
import { ContextBar, type ClusterStatus } from "./ContextBar";

const NAMESPACES = ["apps", "argocd", "cert-manager", "default", "kube-system", "monitoring", "traefik"];
const ADMIN: Identity = { user: "admin", groups: ["system:masters", "system:authenticated"], impersonated: false };
// Two panes side by side, as dockview saves them; the thumb reads only the grid.
const SPLIT = {
  grid: {
    root: { type: "branch", size: 600, data: [{ type: "leaf", size: 400, data: {} }, { type: "leaf", size: 400, data: {} }] },
    width: 800,
    height: 600,
    orientation: "HORIZONTAL",
  },
  panels: {},
} as unknown as NamedLayout["layout"];
const LAYOUTS: NamedLayout[] = [
  { name: "Default", layout: null },
  { name: "Triage", layout: SPLIT },
];

type Args = {
  status?: ClusterStatus | { error: string };
  refuse: boolean;
  onNamespace: (namespace?: string) => void;
  onImpersonate: (impersonation: Impersonation | null) => void;
  onLayout: (index: number) => void;
  onSaveAs: (name: string) => void;
  onSettings: () => void;
};

function Bar({ status, refuse, onNamespace, onImpersonate, onLayout, onSaveAs, onSettings }: Args) {
  const [namespace, setNamespace] = useState<string>();
  const [identity, setIdentity] = useState(ADMIN);
  const [layouts, setLayouts] = useState(LAYOUTS);
  const [active, setActive] = useState(0);
  return (
    <ContextBar
      namespace={
        <NamespacePicker
          namespace={namespace}
          namespaces={NAMESPACES}
          all
          onChange={(next) => {
            setNamespace(next);
            onNamespace(next);
          }}
        />
      }
      identity={
        <IdentityPicker
          identity={identity}
          onImpersonate={async (impersonation) => {
            onImpersonate(impersonation);
            if (refuse) throw { kind: "failed", message: `users "${impersonation?.user}" is forbidden: User "admin" cannot impersonate resource "users"` };
            setIdentity(impersonation ? { ...impersonation, impersonated: true } : ADMIN);
          }}
        />
      }
      layout={
        <LayoutPicker
          layouts={layouts}
          active={active}
          onSelect={(index) => {
            setActive(index);
            onLayout(index);
          }}
          onSaveAs={(name) => {
            setLayouts([...layouts, { name, layout: null }]);
            setActive(layouts.length);
            onSaveAs(name);
          }}
          onReset={() => {}}
        />
      }
      onSettings={onSettings}
      status={status}
    />
  );
}

const meta = {
  title: "Organisms/ContextBar",
  component: Bar,
  args: {
    status: { watches: 3, objects: 212, down: 0, latencyMs: 31 },
    refuse: false,
    onNamespace: fn(),
    onImpersonate: fn(),
    onLayout: fn(),
    onSaveAs: fn(),
    onSettings: fn(),
  },
} satisfies Meta<typeof Bar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Live: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Live · 3 watches · 212 objects");
    await expect(canvas.getByText("API 31 ms")).toBeVisible();
  },
};

/** Home belongs to no cluster, so the settings are all there is. */
export const OnHome: Story = {
  render: ({ onSettings }) => <ContextBar onSettings={onSettings} />,
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await expect(args.onSettings).toHaveBeenCalledOnce();
    await expect(canvas.queryByRole("status")).toBeNull();
  },
};

export const Reconnecting: Story = {
  args: { status: { watches: 2, objects: 64, down: 1, latencyMs: 48 } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Reconnecting · 2 watches · 64 objects");
  },
};

export const Down: Story = {
  args: { status: { error: "connection refused" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(/^Down$/);
  },
};

/** Type to filter, Enter picks the first match; All namespaces comes back from the list. */
export const ChooseNamespace: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.keyboard("{Control>}{Shift>}N{/Shift}{/Control}");
    const filter = canvas.getByRole("searchbox", { name: "Filter namespaces" });
    await waitFor(() => expect(filter).toHaveFocus());
    await userEvent.type(filter, "cert{Enter}");
    await expect(args.onNamespace).toHaveBeenCalledWith("cert-manager");
    await expect(canvas.getByRole("button", { name: "Namespace cert-manager" })).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Namespace cert-manager" }));
    await userEvent.click(canvas.getByRole("button", { name: "All namespaces" }));
    await expect(args.onNamespace).toHaveBeenLastCalledWith(undefined);
  },
};

/** A service account with a group; the bar then shows it in the warning colour, until the context identity is back. */
export const Impersonate: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "As admin" }));
    await userEvent.click(canvas.getByRole("radio", { name: "Service account" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Service account namespace" }), "apps");
    await userEvent.type(canvas.getByRole("textbox", { name: "Service account name" }), "reader");
    await userEvent.type(canvas.getByRole("textbox", { name: "Groups" }), "team-a, team-b");
    await userEvent.click(canvas.getByRole("button", { name: "Impersonate" }));
    await expect(args.onImpersonate).toHaveBeenCalledWith({ user: "system:serviceaccount:apps:reader", groups: ["team-a", "team-b"] });
    const chip = await canvas.findByRole("button", { name: "As system:serviceaccount:apps:reader (impersonated)" });
    await expect(chip).toHaveClass("impersonated");
    // The warning colour, unlike the other chips.
    await expect(getComputedStyle(chip).color).not.toBe(getComputedStyle(canvas.getByRole("button", { name: /^Namespace/ })).color);

    await userEvent.click(chip);
    await userEvent.click(canvas.getByRole("button", { name: "Use the context identity" }));
    await expect(args.onImpersonate).toHaveBeenLastCalledWith(null);
    await expect(await canvas.findByRole("button", { name: "As admin" })).not.toHaveClass("impersonated");
  },
};

/** The cluster refuses: the error shows and the context identity stays. */
export const ImpersonationRefused: Story = {
  args: { refuse: true },
  play: async ({ canvas }) => {
    await userEvent.keyboard("{Control>}{Shift>}A{/Shift}{/Control}");
    await userEvent.type(canvas.getByRole("textbox", { name: "User" }), "jane");
    await userEvent.click(canvas.getByRole("button", { name: "Impersonate" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent('cannot impersonate resource "users"');
    await expect(canvas.getByRole("button", { name: "As admin" })).toBeInTheDocument();
  },
};

/** Ctrl Shift L opens the layouts, each with a preview of its panes; save the current one under a name. */
export const SwitchLayout: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    await userEvent.keyboard("{Control>}{Shift>}L{/Shift}{/Control}");
    const triage = canvas.getByRole("button", { name: "Triage Alt 2" });
    await expect(triage.querySelectorAll(".lthumb i")).toHaveLength(2);
    await userEvent.click(triage);
    await expect(args.onLayout).toHaveBeenCalledWith(1);
    await expect(canvas.getByRole("button", { name: "Layout Triage" })).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Layout Triage" }));
    await userEvent.click(canvas.getByRole("button", { name: "Save current layout as..." }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Layout name" }), "Debug{Enter}");
    await expect(args.onSaveAs).toHaveBeenCalledWith("Debug");
    await expect(canvas.getByRole("button", { name: "Layout Debug" })).toBeVisible();
    await expect(canvasElement.querySelector("#ws-layouts")).not.toBeNull();
  },
};

/** Left and Right move between the pickers. */
export const ArrowKeys: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole("button", { name: "Namespace All namespaces" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("button", { name: "Layout Default" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("button", { name: "As admin" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("button", { name: "Settings" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("button", { name: "Namespace All namespaces" })).toHaveFocus();
  },
};
