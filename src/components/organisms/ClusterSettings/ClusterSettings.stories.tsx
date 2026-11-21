import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ClusterSettings } from "./ClusterSettings";

// The page only reports changes; the app saves them, so each story keeps them in local state.
const meta = {
  title: "Organisms/ClusterSettings",
  component: ClusterSettings,
  args: {
    cluster: { context: "default", server: "https://10.0.100.10:6443", auth: "Client certificate" },
    kubeconfig: "~/.kube/config",
    settings: { name: "homelab", group: "Homelab", environment: "development" },
    onChange: fn(),
    overrides: { tlsServerName: "k3s.home.arpa" },
    onOverridesChange: fn(),
    connection: { version: "v1.35.5+k3s1" },
    onConnect: fn(),
    groups: ["Homelab", "Work"],
    layouts: ["Default", "Triage"],
  },
  render: function Render(args) {
    const [settings, setSettings] = useState(args.settings);
    const [overrides, setOverrides] = useState(args.overrides);
    return (
      <ClusterSettings
        {...args}
        settings={settings}
        onChange={(next) => {
          setSettings(next);
          args.onChange(next);
        }}
        overrides={overrides}
        onOverridesChange={(next) => {
          setOverrides(next);
          args.onOverridesChange(next);
        }}
      />
    );
  },
} satisfies Meta<typeof ClusterSettings>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Homelab: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "homelab" })).toBeVisible();
    await expect(canvas.getByRole("radio", { name: "Development" })).toBeChecked();
    await expect(canvas.getByLabelText("TLS server name")).toHaveValue("k3s.home.arpa");
    await expect(canvas.getByText("Connected, Kubernetes v1.35.5+k3s1")).toBeVisible();
    // Advanced starts collapsed.
    await expect(canvas.getByLabelText("Watch linger")).not.toBeVisible();
  },
};

/** An exec plugin login that expired, on a production cluster with every override set. */
export const Production: Story = {
  args: {
    cluster: { context: "arn:aws:eks:eu-west-1:4821:cluster/prod", server: "https://4821.eks.amazonaws.com", auth: "Exec plugin: aws" },
    kubeconfig: "~/.kube/work.yaml",
    settings: { name: "work-prod", colour: "#e6a35c", icon: "shield", group: "Work", environment: "production", namespace: "payments" },
    overrides: { proxyUrl: "http://proxy.corp:3128", certificateAuthority: "/etc/ssl/corp-ca.pem", connectTimeoutSeconds: 10 },
    connection: { error: { kind: "login", message: "Token has expired. Run aws sso login --profile work." } },
    layouts: [],
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "work-prod" })).toBeVisible();
    await expect(canvas.getByRole("radio", { name: "Production" })).toBeChecked();
    await expect(canvas.getByRole("radio", { name: "Orange" })).toBeChecked();
    await expect(canvas.getByRole("alert")).toHaveTextContent("aws sso login");
    // Production confirms are fixed, so they offer no choice.
    await expect(canvas.queryByRole("radiogroup", { name: "Delete a resource" })).toBeNull();
    await expect(canvas.getAllByText("Type the cluster name")).toHaveLength(2);
    await userEvent.click(canvas.getByRole("button", { name: "Log in again" }));
    await expect(args.onConnect).toHaveBeenCalled();
  },
};

export const Rename: Story = {
  play: async ({ canvas, args }) => {
    const name = canvas.getByLabelText("Display name");
    await userEvent.clear(name);
    await userEvent.type(name, "lab");
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ name: "lab" }));
    await expect(canvas.getByRole("heading", { name: "lab" })).toBeVisible();
    // An empty name falls back to the context.
    await userEvent.clear(name);
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.not.objectContaining({ name: expect.anything() }));
    await expect(canvas.getByRole("heading", { name: "default" })).toBeVisible();
  },
};

export const Overrides: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.clear(canvas.getByLabelText("TLS server name"));
    await expect(args.onOverridesChange).toHaveBeenLastCalledWith({});
    await userEvent.type(canvas.getByLabelText("Connect timeout"), "15");
    await expect(args.onOverridesChange).toHaveBeenLastCalledWith({ connectTimeoutSeconds: 15 });
  },
};

export const Defaults: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByText("Choose pinned kinds"));
    const workloads = within(canvas.getByRole("group", { name: "Workloads" }));
    await userEvent.click(workloads.getByRole("checkbox", { name: "StatefulSet" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ pinned: ["/Pod", "apps/Deployment", "/Service", "apps/StatefulSet"] }),
    );
    await userEvent.click(canvas.getByRole("checkbox", { name: "Timestamps" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ logs: { timestamps: false } }));
  },
};

export const Safety: Story = {
  play: async ({ canvas, args }) => {
    await expect(within(canvas.getByRole("radiogroup", { name: "Delete a resource" })).getByRole("radio", { name: "Confirm" })).toBeChecked();
    await expect(within(canvas.getByRole("radiogroup", { name: "Cordon or drain a node" })).getByRole("radio", { name: "Type the name" })).toBeChecked();
    await userEvent.click(within(canvas.getByRole("radiogroup", { name: "Delete a resource" })).getByRole("radio", { name: "Type the name" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ safety: { checks: { delete: "type" } } }));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Read-only" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ safety: { readOnly: true, checks: { delete: "type" } } }));
  },
};

export const Advanced: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("heading", { name: "Advanced" }));
    const linger = canvas.getByLabelText("Watch linger");
    await expect(linger).toBeVisible();
    await userEvent.type(linger, "60");
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ advanced: { lingerSeconds: 60 } }));
  },
};

export const Keyboard: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByLabelText("Display name")).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole("radio", { name: "Blue" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("radio", { name: "Green" })).toBeChecked();
  },
};
