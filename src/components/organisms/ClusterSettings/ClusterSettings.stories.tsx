import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { PortForwardList } from "../PortForwardList/PortForwardList";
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
    builtInRules: [
      { layer: "deployed", field: "annotation", key: "argocd.argoproj.io/tracking-id", shows: "Argo CD", confidence: "med" },
      { layer: "deployed", field: "label", key: "app.kubernetes.io/managed-by", value: "Helm", shows: "Helm", confidence: "med" },
      { layer: "deployed", field: "label", key: "app.kubernetes.io/instance", shows: "Argo CD", confidence: "low" },
    ],
    globalRules: [{ layer: "managed", field: "label", key: "team", shows: "Team" }],
    onTestProvenance: fn(async () => ({
      managedBy: { kind: "ExternalSecret", name: "authentik-db", confidence: "high" as const, source: "ownerReference" },
      deployedBy: { kind: "Ansible", name: "", confidence: "med" as const, source: "label app.kubernetes.io/managed-by" },
      lastWrittenBy: null,
    })),
    onDetectMetrics: fn(async () => ({
      metricsApi: { service: "kube-system/metrics-server", available: true },
      candidates: [
        { product: "Prometheus", source: { via: "service" as const, namespace: "monitoring", name: "prometheus-operated", port: 9090, path: "" }, version: "3.5.0", error: null },
        {
          product: "Prometheus",
          source: { via: "service" as const, namespace: "monitoring", name: "prometheus-node-exporter", port: 9100, path: "" },
          version: null,
          error: "404 page not found",
        },
      ],
    })),
    onTestMetrics: fn(async () => ({ series: 3, rows: [{ labels: { container: "app" }, value: "0.25" }] })),
    onProbeMetrics: fn(async () => [
      {
        id: "kube-prometheus",
        name: "kube-prometheus-stack, VictoriaMetrics k8s-stack",
        found: 2,
        total: 3,
        queries: [
          { panel: "pod-cpu", label: "Pod CPU", promql: 'rate(container_cpu_usage_seconds_total{pod="$pod"}[$window])', missing: [] },
          { panel: "node-disk-io", label: "Node disk I/O", promql: "rate(node_disk_io_time_seconds_total[$window])", missing: ["node_disk_io_time_seconds_total"] },
        ],
      },
      { id: "gke", name: "Google Cloud Managed Service for Prometheus", found: 0, total: 9, queries: [] },
    ]),
    onSaveMetricsSecret: fn(async () => {}),
    onSaveArgoCdToken: fn(async () => {}),
    onArgoCdTokenSaved: fn(async () => false),
    onTestArgoCd: fn(async () => "binnacle-viewer"),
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
    await expect(canvas.getByRole("tab", { name: "Cluster" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("radio", { name: "Development" })).toBeChecked();
    await expect(canvas.getByLabelText("TLS server name")).toHaveValue("k3s.home.arpa");
    await expect(canvas.getByText("Connected, Kubernetes v1.35.5+k3s1")).toBeVisible();
    // Advanced and the provenance rules start folded.
    await expect(canvas.getByLabelText("Watch linger")).not.toBeVisible();
    await expect(canvas.getByLabelText("Shows as")).not.toBeVisible();
  },
};

/** The section list jumps to a section, opens a folded one, and marks the section scrolled to. */
export const SectionJump: Story = {
  play: async ({ canvas }) => {
    const sections = within(canvas.getByRole("navigation", { name: "Sections" }));
    const jump = (name: string) => sections.getByRole("button", { name });
    await expect(jump("Identity")).toHaveAttribute("aria-current", "location");

    await userEvent.click(jump("Safety"));
    await waitFor(() => expect(Math.abs(canvas.getByRole("region", { name: "Safety" }).getBoundingClientRect().top)).toBeLessThan(2));
    await expect(jump("Safety")).toHaveAttribute("aria-current", "location");
    await expect(jump("Identity")).not.toHaveAttribute("aria-current");

    canvas.getByRole("region", { name: "Defaults" }).scrollIntoView({ block: "start" });
    await waitFor(() => expect(jump("Defaults")).toHaveAttribute("aria-current", "location"));

    await userEvent.click(jump("Advanced"));
    await expect(canvas.getByLabelText("Watch linger")).toBeVisible();
    await expect(jump("Advanced")).toHaveAttribute("aria-current", "location");
  },
};

/** A link to the query packs, such as from a detail with no metrics, opens the Metrics tab. */
export const MetricsLink: Story = {
  args: { at: { section: "packs" }, settings: { metrics: { history: { via: "service", namespace: "monitoring", name: "prometheus", port: 9090, path: "" } } } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Metrics" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("heading", { name: "Query pack" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Metrics" })).toBeVisible();
    await expect(canvas.queryByRole("navigation", { name: "Sections" })).toBeNull();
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

/** The forwards of this cluster, listed as the Port forwards view lists them. */
export const PortForwards: Story = {
  args: {
    forwards: (
      <PortForwardList
        forwards={[{ id: 1, context: "default", namespace: "monitoring", kind: "Service", name: "grafana", port: 80, localPort: 3000, pod: "grafana-6b7c8d9f5-h2j4k", startedAt: Date.now() }]}
        settings={{}}
        onStop={fn()}
        onRestore={fn()}
      />
    ),
  },
  play: async ({ canvas }) => {
    const section = canvas.getByRole("region", { name: "Port forwards" });
    await expect(within(section).getByRole("row", { name: /localhost:3000/ })).toBeVisible();
    await expect(within(section).getByRole("switch", { name: "Restore on launch" })).not.toBeChecked();
  },
};

export const Keyboard: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("tab", { name: "Cluster" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("tab", { name: "Metrics" })).toHaveFocus();
    await expect(canvas.getByRole("tab", { name: "Metrics" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowLeft}");
    await expect(canvas.getByRole("tab", { name: "Cluster" })).toHaveAttribute("aria-selected", "true");
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Identity" })).toHaveFocus();

    await userEvent.click(canvas.getByLabelText("Display name"));
    await userEvent.tab();
    await expect(canvas.getByRole("radio", { name: "Blue" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("radio", { name: "Green" })).toBeChecked();
  },
};

/** A custom rule runs before the built-in ones; the test evaluates the saved rules against one object. */
export const ProvenanceRules: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("heading", { name: "Provenance rules" }));
    const add = within(canvas.getByRole("form", { name: "Add rule" }));
    await expect(add.getByRole("button", { name: "Add rule" })).toBeDisabled();
    await userEvent.type(add.getByLabelText("Key"), "app.kubernetes.io/managed-by");
    await userEvent.type(add.getByLabelText("Value"), "ansible");
    await userEvent.type(add.getByLabelText("Shows as"), "Ansible");
    await userEvent.click(add.getByRole("button", { name: "Add rule" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provenance: { rules: [{ layer: "deployed", field: "label", key: "app.kubernetes.io/managed-by", value: "ansible", shows: "Ansible" }] },
      }),
    );
    const rows = canvas.getAllByRole("row").map((row) => row.textContent);
    // Built-in owner reference first, the custom rule next, the global rule, then the built-in labels.
    await expect(rows[2]).toContain("label app.kubernetes.io/managed-by=ansible");
    await expect(rows[2]).toContain("Custom");
    await expect(rows[3]).toContain("label team");
    await expect(rows[3]).toContain("Global");

    const test = within(canvas.getByRole("form", { name: "Test against a resource" }));
    await userEvent.type(test.getByLabelText("Kind to test"), "Secret");
    await userEvent.type(test.getByLabelText("Object to test"), "apps/authentik-db");
    await userEvent.click(test.getByRole("button", { name: "Test" }));
    await expect(args.onTestProvenance).toHaveBeenCalledWith({ group: "", kind: "Secret", namespace: "apps", name: "authentik-db" });
    await expect(await canvas.findByText("ExternalSecret")).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Remove rule label app.kubernetes.io/managed-by=ansible" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ provenance: { rules: undefined } }));
  },
};

/** Detection lists what answered; the user confirms one, then tests it. A URL source keeps its secret out of the settings. */
export const Metrics: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Metrics" }));
    await userEvent.click(canvas.getByRole("button", { name: "Detect sources" }));
    const found = within(await canvas.findByRole("table", { name: "Found on this cluster" }));
    await expect(found.getByText("kube-system/metrics-server")).toBeVisible();
    await expect(found.getByText("404 page not found")).toBeVisible();
    await expect(found.queryByRole("button", { name: "Use monitoring/prometheus-node-exporter:9100" })).toBeNull();
    await userEvent.click(found.getByRole("button", { name: "Use monitoring/prometheus-operated:9090" }));
    const history = { via: "service", namespace: "monitoring", name: "prometheus-operated", port: 9090, path: "" };
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ metrics: { history } }));
    await expect(canvas.getByRole("textbox", { name: "Service" })).toHaveValue("prometheus-operated");

    await userEvent.click(within(canvas.getByRole("form", { name: "Test the source" })).getByRole("button", { name: "Test" }));
    await expect(args.onTestMetrics).toHaveBeenCalledWith(history, "up");
    await expect(await canvas.findByRole("status")).toHaveTextContent("3 series");

    await userEvent.click(within(canvas.getByRole("radiogroup", { name: "History source" })).getByRole("radio", { name: "Direct URL" }));
    await userEvent.type(canvas.getByLabelText("URL"), "https://prom.example.com");
    await userEvent.click(within(canvas.getByRole("radiogroup", { name: "Auth" })).getByRole("radio", { name: "Bearer" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ metrics: { history: { via: "url", url: "https://prom.example.com", auth: "bearer" } } }),
    );
    await userEvent.type(canvas.getByLabelText("Token"), "s3cret");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(args.onSaveMetricsSecret).toHaveBeenCalledWith("s3cret");
    await expect(await canvas.findByText("Saved in the OS keychain")).toBeVisible();
    await expect(canvas.getByLabelText("Token")).toHaveValue("");

    await userEvent.click(within(canvas.getByRole("radiogroup", { name: "History source" })).getByRole("radio", { name: "None" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ metrics: undefined }));
  },
};

/** The Argo CD API URL goes to the settings, its token only to the OS keychain. */
export const ArgoCd: Story = {
  play: async ({ canvas, args }) => {
    const section = within(canvas.getByRole("region", { name: "Argo CD API" }));
    await userEvent.type(section.getByLabelText("API URL"), "https://argocd.example.com");
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ argocd: { url: "https://argocd.example.com" } }));
    await userEvent.type(section.getByLabelText("Argo CD token"), "s3cret");
    await userEvent.click(section.getByRole("button", { name: "Save" }));
    await expect(args.onSaveArgoCdToken).toHaveBeenCalledWith("s3cret");
    await expect(await section.findByText("Saved in the OS keychain")).toBeVisible();
    await expect(section.getByLabelText("Argo CD token")).toHaveValue("");
    const integrations = within(canvas.getByRole("region", { name: "Integrations" }));
    await expect(integrations.getByText("https://argocd.example.com")).toBeVisible();
    await expect(integrations.getByText("Token saved in the OS keychain")).toBeVisible();
    await userEvent.click(section.getByRole("button", { name: "Test" }));
    await expect(args.onTestArgoCd).toHaveBeenCalled();
    await expect(await section.findByRole("status")).toHaveTextContent("Connected as binnacle-viewer");
  },
};

/** A token Argo CD refuses: the Test button says why in plain words. */
export const ArgoCdTestFails: Story = {
  args: {
    settings: { argocd: { url: "https://argocd.example.com" } },
    onTestArgoCd: fn(async () => {
      throw {
        kind: "failed",
        message: "Argo CD did not accept the token. Use an API key of an account with the apiKey capability (Settings > Accounts in Argo CD).",
      };
    }),
  },
  play: async ({ canvas }) => {
    const section = within(canvas.getByRole("region", { name: "Argo CD API" }));
    await userEvent.click(section.getByRole("button", { name: "Test" }));
    await expect(await section.findByRole("alert")).toHaveTextContent("Argo CD did not accept the token.");
  },
};

/** Without an API URL there is nothing to test. */
export const ArgoCdTestWithoutUrl: Story = {
  play: async ({ canvas, args }) => {
    const section = within(canvas.getByRole("region", { name: "Argo CD API" }));
    await expect(section.getByRole("button", { name: "Test" })).toBeDisabled();
    await expect(args.onTestArgoCd).not.toHaveBeenCalled();
  },
};

/** A summary of the metrics source, the provenance rules, the Argo CD API and the Helm binary, read-only. */
export const Integrations: Story = {
  args: {
    settings: {
      metrics: { history: { via: "service", namespace: "monitoring", name: "prometheus", port: 9090, path: "" } },
      provenance: { rules: [{ layer: "deployed", field: "label", key: "app.kubernetes.io/managed-by", value: "ansible", shows: "Ansible" }] },
      argocd: { url: "https://argocd.home.arpa" },
      helm: { binary: "/usr/bin/helm" },
    },
    onArgoCdTokenSaved: fn(async () => true),
  },
  play: async ({ canvas }) => {
    const integrations = within(canvas.getByRole("region", { name: "Integrations" }));
    await expect(integrations.getByText("service monitoring/prometheus:9090")).toBeVisible();
    await expect(integrations.getByText("1 global rule, then 1 rule of this cluster")).toBeVisible();
    await expect(integrations.getByText("https://argocd.home.arpa")).toBeVisible();
    await expect(await integrations.findByText("Token saved in the OS keychain")).toBeVisible();
    await expect(integrations.getByText("/usr/bin/helm")).toBeVisible();
  },
};

/** Without any integration set up, each row says so. */
export const NoIntegrations: Story = {
  play: async ({ canvas }) => {
    const integrations = within(canvas.getByRole("region", { name: "Integrations" }));
    await expect(integrations.getByText("No history source")).toBeVisible();
    await expect(integrations.getByText("No API URL")).toBeVisible();
    await expect(await integrations.findByText("No token")).toBeVisible();
    await expect(integrations.getByText("helm, from the PATH")).toBeVisible();
  },
};

/** With a source, the pack whose metric names the source has lists its queries; the user overrides one, tests and resets it. */
export const QueryPack: Story = {
  args: { settings: { metrics: { history: { via: "service", namespace: "monitoring", name: "prometheus", port: 9090, path: "" } } } },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Metrics" }));
    await userEvent.click(canvas.getByRole("button", { name: "Check metric names" }));
    const queries = within(await canvas.findByRole("table", { name: "Queries" }));
    await expect(canvas.getByRole("combobox", { name: "Query pack" })).toHaveDisplayValue("Auto: kube-prometheus-stack, VictoriaMetrics k8s-stack");
    await expect(queries.getByText("Not found: node_disk_io_time_seconds_total")).toBeVisible();

    await userEvent.click(queries.getByRole("button", { name: "Edit Pod CPU" }));
    const editor = within(canvas.getByRole("form", { name: "Edit Pod CPU" }));
    await userEvent.type(editor.getByRole("textbox", { name: "Pod CPU, from the pack" }), " * 2");
    const promql = 'rate(container_cpu_usage_seconds_total{pod="$pod"}[$window]) * 2';
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ metrics: expect.objectContaining({ queries: { "pod-cpu": promql } }) }));
    await expect(queries.getByText("Overridden")).toBeVisible();

    await userEvent.type(editor.getByRole("textbox", { name: "$pod" }), "web-0");
    await userEvent.click(editor.getByRole("button", { name: "Test" }));
    await expect(args.onProbeMetrics).toHaveBeenCalledWith(args.settings.metrics?.history);
    await expect(args.onTestMetrics).toHaveBeenLastCalledWith(args.settings.metrics?.history, promql, { pod: "web-0", window: "5m", step: "1m" });
    await expect(await editor.findByRole("status")).toHaveTextContent("3 series");
    await expect(within(editor.getByRole("table", { name: "Preview" })).getByText('{container="app"}')).toBeVisible();

    await userEvent.click(editor.getByRole("button", { name: "Reset to pack" }));
    await expect(args.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ metrics: { history: args.settings.metrics?.history } }));
  },
};
