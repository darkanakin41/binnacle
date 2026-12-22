import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Button } from "./components/atoms/Button/Button";
import { ConfigOrigins, type Origins } from "./ConfigOrigins";

// Sample data, as `config_origins` returns it for a Deployment with 3 pods.
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const entry = (name: string, origin: Origins["files"][number]["origin"], more = {}) => ({ container: "api", name, origin, fixed: true, missing: false, older: null, ...more });
const source = (kind: "ConfigMap" | "Secret", name: string, more = {}) => ({ kind, name, access: "read" as const, externalSecret: null, written: null, older: 0, ...more });
const ORIGINS: Origins = {
  variables: [
    entry("DB_PASSWORD", { source: 0, key: "password" }, { older: 2 }),
    entry("DB_HOST", { source: 1, key: "host" }),
    entry("LEGACY_TOKEN", { source: 0, key: "token" }, { missing: true, older: 2 }),
    entry("LICENCE_*", { source: 2, key: null }),
    entry("REGION", { text: "Set in the pod spec" }),
  ],
  files: [
    entry("/etc/tls/tls.crt", { source: 3, key: "tls.crt" }, { fixed: false }),
    entry("/app/config.yaml", { source: 1, key: "config.yaml" }),
    entry("/etc/tls/ca.crt", { source: 3, key: "ca.crt" }, { older: 0 }),
  ],
  sources: [
    source("Secret", "shop-db", { externalSecret: "shop-db", written: ago(12), older: 2 }),
    source("ConfigMap", "api-config"),
    source("Secret", "licence", { access: "denied" }),
    source("Secret", "api-tls", { written: ago(9000) }),
  ],
  pods: 3,
};
const NONE: Origins = { variables: [], files: [], sources: [], pods: 1 };

let answer: () => unknown;
const meta = {
  title: "Pages/ConfigOrigins",
  component: ConfigOrigins,
  args: { resource: { context: "k3d", group: "apps", kind: "Deployment", namespace: "shop", name: "api" }, onOpen: fn() },
  decorators: [(Story) => <div style={{ width: 860, height: 520, display: "flex" }}>{Story()}</div>],
  beforeEach: () => {
    answer = () => ORIGINS;
    mockIPC((cmd) => {
      if (cmd === "config_origins") return answer();
      throw new Error(`unexpected ${cmd}`);
    });
    return clearMocks;
  },
} satisfies Meta<typeof ConfigOrigins>;
export default meta;
type Story = StoryObj<typeof meta>;

const row = async (canvas: ReturnType<typeof within>, name: string) => (await canvas.findByRole("rowheader", { name })).closest("tr")!;

export const Workload: Story = {
  args: { restart: <Button size="sm">Restart api</Button> },
  play: async ({ canvas, args }) => {
    const password = await row(canvas, "DB_PASSWORD");
    await expect(password).toHaveTextContent("Secret shop-db key password from ExternalSecret shop-db 2 of 3 older than the Secret");
    await expect(canvas.getByRole("region", { name: "Older configuration" })).toHaveTextContent("2 pods started before Secret shop-db was last written, 12m ago.");
    await expect(canvas.getByRole("button", { name: "Restart api" })).toBeEnabled();
    // The cluster does not record when this ConfigMap was written, so nothing is said.
    await expect((await row(canvas, "DB_HOST")).cells[2]).toBeEmptyDOMElement();
    await expect(await row(canvas, "LEGACY_TOKEN")).toHaveTextContent("No such key");
    await expect(await row(canvas, "LICENCE_*")).toHaveTextContent("You may not read the Secret");
    await expect(await row(canvas, "/etc/tls/tls.crt")).toHaveTextContent("Refreshes by itself");
    await userEvent.click(within(password).getByRole("button", { name: "ExternalSecret shop-db" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ context: "k3d", group: "external-secrets.io", kind: "ExternalSecret", namespace: "shop", name: "shop-db" });
  },
};

/** A pod with two containers names the container of each entry. */
export const Pod: Story = {
  args: { resource: { context: "k3d", group: "", kind: "Pod", namespace: "shop", name: "api-1" } },
  beforeEach: () => {
    answer = () => ({ ...ORIGINS, variables: [...ORIGINS.variables, { ...ORIGINS.variables[1], container: "proxy" }], pods: 1 });
  },
  play: async ({ canvas }) => {
    await expect(await row(canvas, "DB_PASSWORD")).toHaveTextContent("Older than the Secret");
    await expect(canvas.getByRole("region", { name: "Older configuration" })).toHaveTextContent("This pod started before Secret shop-db was last written");
    await expect(canvas.getAllByRole("columnheader", { name: "Container" })).toHaveLength(2);
  },
};

export const Nothing: Story = {
  beforeEach: () => {
    answer = () => NONE;
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("The spec sets no environment variable.")).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Older configuration" })).toBeNull();
  },
};

export const Failed: Story = {
  beforeEach: () => {
    answer = () => Promise.reject({ kind: "failed", message: "deployments.apps \"api\" not found" });
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Cannot read where the configuration comes from");
    answer = () => NONE;
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByText("The spec sets no environment variable.")).toBeVisible();
  },
};
