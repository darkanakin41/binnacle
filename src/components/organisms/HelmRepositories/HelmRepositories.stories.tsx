import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { HelmRepositories, type Chart, type ChartVersion, type Repository } from "./HelmRepositories";

// Sample data: a homelab cluster whose Argo CD and Flux deploy from three repositories, and one added by hand.
const REPOSITORIES: Repository[] = [
  {
    name: "grafana.github.io/helm-charts",
    url: "https://grafana.github.io/helm-charts",
    added: false,
    users: [{ kind: "Application", namespace: "argocd", name: "grafana", chart: "grafana", version: "8.5.0" }],
  },
  {
    name: "podinfo",
    url: "https://stefanprodan.github.io/podinfo",
    added: false,
    users: [
      { kind: "HelmRepository", namespace: "flux-system", name: "podinfo", chart: "", version: "" },
      { kind: "HelmRelease", namespace: "apps", name: "podinfo", chart: "podinfo", version: "6.x" },
    ],
  },
  {
    name: "ghcr.io/acme/charts",
    url: "oci://ghcr.io/acme/charts",
    added: false,
    users: [{ kind: "Application", namespace: "argocd", name: "api", chart: "api", version: "1.4.0" }],
  },
  { name: "private", url: "https://charts.acme.internal/stable", added: true, users: [] },
];
const CHARTS: Chart[] = [
  { name: "grafana", version: "8.6.0", appVersion: "11.2.0", description: "The leading tool for querying and visualizing time series and metrics.", versions: 3 },
  { name: "loki", version: "6.12.0", appVersion: "3.1.1", description: "Loki", versions: 40 },
];
const VERSIONS: ChartVersion[] = [
  { version: "8.6.0", appVersion: "11.2.0", created: "2026-11-21T10:12:00Z", description: "" },
  { version: "8.5.0", appVersion: "11.1.0", created: "2026-11-02T08:40:00Z", description: "" },
  { version: "8.4.2", appVersion: "11.1.0", created: "2026-10-15T16:03:00Z", description: "" },
];
const README = "# Grafana Helm Chart\n\n<script>alert('not run')</script>\n\n## Get Repo Info\n\nhelm repo add grafana https://grafana.github.io/helm-charts\n";
const VALUES = "replicas: 1\npersistence:\n  enabled: false\n";

const meta = {
  title: "Organisms/HelmRepositories",
  component: HelmRepositories,
  args: {
    cluster: "homelab",
    repositories: REPOSITORIES,
    charts: { "https://grafana.github.io/helm-charts": { charts: CHARTS }, "https://charts.acme.internal/stable": { error: "The repository refused access (401 Unauthorized): set its credentials." } },
    usedBy: [],
    onOpen: fn(),
    onRefresh: fn(),
    onSelect: fn(),
    onVersion: fn(),
    onAdd: fn(async (_name: string, _url: string): Promise<void> => {}),
    onRemove: fn(),
    savedUsername: fn(async (_url: string): Promise<string | null> => null),
    onSaveCredentials: fn(async () => {}),
  },
} satisfies Meta<typeof HelmRepositories>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The tree: repositories collapse, an HTTP one lists the charts of its index, an OCI one the charts the cluster uses. */
export const Tree: Story = {
  play: async ({ canvas, args }) => {
    const grafana = canvas.getByRole("button", { name: /grafana\.github\.io/ });
    await expect(grafana).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(grafana);
    await expect(args.onOpen).toHaveBeenCalledWith(REPOSITORIES[0]);
    await userEvent.click(canvas.getByRole("button", { name: /^loki/ }));
    await expect(args.onSelect).toHaveBeenCalledWith("https://grafana.github.io/helm-charts", "loki");
    await userEvent.click(grafana);
    await expect(canvas.queryByRole("button", { name: /^loki/ })).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: /ghcr\.io/ }));
    await expect(canvas.getByRole("button", { name: "api" })).toBeVisible();
    await userEvent.type(canvas.getByRole("textbox", { name: "Chart name" }), "worker{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("oci://ghcr.io/acme/charts", "worker");
    await expect(canvas.getByRole("button", { name: "worker" })).toBeVisible();
  },
};

/** A repository that refuses access offers its credentials; only one added by hand can be removed. */
export const RefusedAndCredentials: Story = {
  args: { savedUsername: fn(async (_url: string): Promise<string | null> => "robot") },
  play: async ({ canvas, args }) => {
    await expect(canvas.queryByRole("button", { name: "Remove grafana.github.io/helm-charts" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /private/ }));
    await expect(canvas.getByRole("alert")).toHaveTextContent("refused access");
    await userEvent.click(canvas.getByRole("button", { name: "Set credentials" }));
    const form = canvas.getByRole("form", { name: "Credentials of private" });
    await waitFor(() => expect(form).toHaveTextContent("Saved for robot in the OS keychain."));
    await expect(canvas.getByRole("textbox", { name: "Username" })).toHaveValue("robot");
    await userEvent.type(canvas.getByLabelText("Password or token"), "s3cret");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(args.onSaveCredentials).toHaveBeenCalledWith("https://charts.acme.internal/stable", "robot", "s3cret");
    await waitFor(() => expect(canvas.queryByRole("form", { name: "Credentials of private" })).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Remove private" }));
    await expect(args.onRemove).toHaveBeenCalledWith("https://charts.acme.internal/stable");
  },
};

/** Adding by hand: a refusal stays in the form, a success closes it. */
export const Add: Story = {
  args: {
    onAdd: fn(async (_name: string, url: string): Promise<void> => {
      if (url.startsWith("ftp")) throw { message: "The repository URL must start with https://, http:// or oci://." };
    }),
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add repository" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), "bitnami");
    await userEvent.type(canvas.getByRole("textbox", { name: "URL" }), "ftp://charts");
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("must start with https://");
    await userEvent.clear(canvas.getByRole("textbox", { name: "URL" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "URL" }), "oci://registry-1.docker.io/bitnamicharts");
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await expect(args.onAdd).toHaveBeenLastCalledWith("bitnami", "oci://registry-1.docker.io/bitnamicharts");
    await waitFor(() => expect(canvas.queryByRole("form", { name: "Add a repository" })).toBeNull());
  },
};

/** The chart detail: its versions with the one each object runs, then the README and default values as plain text. */
export const ChartDetail: Story = {
  args: {
    selected: { url: "https://grafana.github.io/helm-charts", chart: "grafana" },
    versions: VERSIONS,
    version: "8.6.0",
    files: { readme: README, values: VALUES },
    usedBy: [
      { kind: "Application", namespace: "argocd", name: "grafana", version: "8.5.0" },
      { kind: "Helm release", namespace: "monitoring", name: "grafana-lab", version: "8.4.2" },
    ],
  },
  play: async ({ canvas, args }) => {
    const detail = canvas.getByRole("region", { name: "Chart grafana" });
    await expect(canvas.getByRole("list", { name: "Used by" })).toHaveTextContent("Application grafana in argocd 8.5.0");
    const rows = canvas.getAllByRole("row");
    await expect(rows[2]).toHaveTextContent("8.5.011.1.02026-11-02grafana");
    await userEvent.click(canvas.getByRole("button", { name: "8.4.2" }));
    await expect(args.onVersion).toHaveBeenCalledWith("8.4.2");
    await userEvent.click(canvas.getByRole("tab", { name: "README" }));
    const readme = canvas.getByRole("tabpanel", { name: "README" });
    await expect(readme).toHaveTextContent("<script>alert('not run')</script>");
    await expect(detail.querySelector("script")).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Default values" }));
    await expect(canvas.getByRole("tabpanel", { name: "Default values" })).toHaveTextContent("persistence:");
  },
};

/** An OCI chart: tags only, as the registry knows no dates or app versions. */
export const OciChart: Story = {
  args: {
    selected: { url: "oci://ghcr.io/acme/charts", chart: "api" },
    versions: ["1.5.0", "1.4.0", "1.3.2"].map((version) => ({ version, appVersion: "", created: "", description: "" })),
    version: "1.5.0",
    usedBy: [{ kind: "Application", namespace: "argocd", name: "api", version: "1.4.0" }],
  },
};

export const VersionsRefused: Story = {
  args: {
    selected: { url: "https://charts.acme.internal/stable", chart: "billing" },
    versionsError: "The repository refused access (401 Unauthorized): set its credentials.",
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Set credentials" }));
    await expect(canvas.getByRole("form", { name: "Credentials of private" })).toBeVisible();
  },
};

export const Empty: Story = { args: { repositories: [] } };

export const Loading: Story = { args: { repositories: undefined } };
