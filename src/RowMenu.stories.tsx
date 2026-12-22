import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, fn, spyOn, userEvent, waitFor, within } from "storybook/test";
import type { Resource } from "./Palette";
import { ResourceView } from "./ResourceView";
import { RowMenu } from "./RowMenu";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";

// Sample data: one object per story, read by the real detail header from a mocked cluster.
const EXTRA = {
  health: { status: "ok", problem: false },
  events: [],
  children: [],
  nextRun: null,
  argoApplication: null,
  upstream: [],
  certificate: null,
  routes: [],
  nodeCapacity: null, volumeUsage: null,
  provenance: { managedBy: null, deployedBy: null, lastWrittenBy: null },
};
const metadata = (name: string, namespace?: string, extra = {}) => ({ name, namespace, uid: name, resourceVersion: "1", creationTimestamp: "2026-11-01T00:00:00Z", ...extra });
const POD = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: metadata("web-7d9f", "shop"),
  spec: { containers: [{ name: "web", image: "nginx", ports: [{ containerPort: 80 }] }] },
  status: { phase: "Running" },
} as KubeObject;
const DEPLOYMENT = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: metadata("web", "shop"),
  spec: { replicas: 2, selector: { matchLabels: { app: "web" } }, template: { spec: { containers: [{ name: "web", image: "nginx" }] } } },
  status: {},
} as KubeObject;
const NODE = { apiVersion: "v1", kind: "Node", metadata: metadata("worker-1"), spec: {}, status: {} } as KubeObject;
const SECRET = {
  apiVersion: "v1",
  kind: "Secret",
  metadata: metadata("db", "shop", { ownerReferences: [{ apiVersion: "external-secrets.io/v1", kind: "ExternalSecret", name: "db", uid: "es", controller: true }] }),
  data: { password: "c2VjcmV0" },
} as KubeObject;

const resourceOf = (object: KubeObject): Resource => ({
  context: "k3d",
  group: object.apiVersion.includes("/") ? object.apiVersion.split("/")[0] : "",
  kind: object.kind,
  namespace: object.metadata.namespace ?? "",
  name: object.metadata.name,
});

const deletes = fn();

/**
 * A list row beside the detail it opened, as KindList wires them: right-click or Shift F10 opens the menu. With a
 * `namesake`, the detail of that object is open first, and the row's own detail mounts on "Show the detail".
 */
function Row({ object, namesake }: { object: KubeObject; denied?: string[]; namesake?: KubeObject }) {
  const resource = resourceOf(object);
  const row = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number }>();
  const [mounted, setMounted] = useState(!namesake);
  const view = (resource: Resource) => <ResourceView resource={resource} onOpen={fn()} onLogs={fn()} onShell={fn()} onForwarded={fn()} onSettings={fn()} />;
  return (
    <>
      {namesake && view(resourceOf(namesake))}
      {!mounted && (
        <button type="button" onClick={() => setMounted(true)}>
          Show the detail
        </button>
      )}
      <button
        ref={row}
        type="button"
        onContextMenu={(e) => {
          e.preventDefault();
          setAt({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => e.shiftKey && e.key === "F10" && setAt({ x: 0, y: 0 })}
      >
        {resource.name}
      </button>
      {mounted && view(resource)}
      {at && (
        <RowMenu
          resource={resource}
          at={at}
          onClose={(refocus) => {
            if (refocus) row.current?.focus();
            setAt(undefined);
          }}
        />
      )}
    </>
  );
}

const meta = {
  title: "Organisms/RowMenu",
  component: Row,
  beforeEach: ({ args }) => {
    deletes.mockClear();
    mockIPC((cmd, payload) => {
      const { verb, namespace } = payload as { verb: string; namespace: string };
      if (cmd === "resource_detail") return { object: namespace === args.namesake?.metadata.namespace ? args.namesake : args.object, ...EXTRA };
      if (cmd === "delete_resource") return deletes(payload);
      if (cmd === "can_i") return { allowed: !args.denied?.includes(verb), reason: "", plural: `${args.object.kind.toLowerCase()}s` };
      throw new Error(`unexpected ${cmd}`);
    });
    return clearMocks;
  },
} satisfies Meta<typeof Row>;
export default meta;
type Story = StoryObj<typeof meta>;

const openMenu = async (canvasElement: HTMLElement, name: string, last: string) => {
  const canvas = within(canvasElement);
  // The header shows its last button once every access review answered.
  await canvas.findByRole("button", { name: last }, { timeout: 5000 });
  await userEvent.pointer({ keys: "[MouseRight]", target: canvas.getByRole("button", { name }) });
  return canvas.findByRole("menu");
};
const labels = (menu: HTMLElement) => within(menu).getAllByRole("menuitem").map((item) => item.textContent);

export const Pod: Story = {
  args: { object: POD },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement, "web-7d9f", "Delete");
    await waitFor(() => expect(labels(menu)).toEqual(["Copy name", "Copy namespace/name", "Logs", "Shell", "Debug", "Download file", "Edit YAML", "Port forward", "Delete"]));
    await expect(within(menu).getByRole("menuitem", { name: "Copy name" })).toHaveFocus();
    await expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveClass("danger");
  },
};

export const Deployment: Story = {
  args: { object: DEPLOYMENT },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement, "web", "Delete");
    await waitFor(() => expect(labels(menu)).toEqual(["Copy name", "Copy namespace/name", "Logs", "Edit YAML", "Scale", "Restart", "Delete"]));
  },
};

export const Node: Story = {
  args: { object: NODE },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement, "worker-1", "Delete");
    // A node has no namespace to copy.
    await waitFor(() => expect(labels(menu)).toEqual(["Copy name", "Edit YAML", "Cordon", "Drain", "Delete"]));
  },
};

export const SecretOfAnExternalSecret: Story = {
  args: { object: SECRET },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement, "db", "Delete");
    await waitFor(() => expect(labels(menu)).toEqual(["Copy name", "Copy namespace/name", "Edit YAML", "Force sync", "Delete"]));
  },
};

export const DeniedDelete: Story = {
  args: { object: POD, denied: ["delete"] },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement, "web-7d9f", "Delete");
    // With the reason the header shows under its disabled Delete.
    const remove = await within(menu).findByRole("menuitem", { name: "Delete Your user on k3d may not delete pods/web-7d9f in shop." });
    await expect(remove).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(remove);
    await expect(within(canvasElement).queryByRole("dialog")).toBeNull();
  },
};

export const Keyboard: Story = {
  args: { object: POD },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await canvas.findByRole("button", { name: "Delete" }, { timeout: 5000 });
    const row = canvas.getByRole("button", { name: "web-7d9f" });
    row.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await canvas.findByRole("menu");
    await userEvent.keyboard("{ArrowDown}");
    await expect(within(menu).getByRole("menuitem", { name: "Copy namespace/name" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    await expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("menu")).toBeNull();
    await expect(row).toHaveFocus();

    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(write).toHaveBeenCalledWith("shop/web-7d9f");
    await expect(canvas.queryByRole("menu")).toBeNull();
    await expect(row).toHaveFocus();

    // Delete runs the header's flow: its confirmation.
    await userEvent.keyboard("{Shift>}{F10}{/Shift}{End}{Enter}");
    await expect(await canvas.findByRole("dialog")).toHaveTextContent("Delete pod web-7d9f?");
  },
};

export const NamesakeInAnotherNamespace: Story = {
  args: { object: POD, namesake: { ...POD, metadata: metadata("web-7d9f", "other") } as KubeObject },
  // Both details share a name on one page here; the app shows them in separate panes.
  parameters: { a11y: { config: { rules: [{ id: "landmark-unique", enabled: false }] } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The detail of the pod of "other" is open; the row is the pod of "shop", whose detail has not mounted yet.
    await canvas.findByRole("button", { name: "Delete" }, { timeout: 5000 });
    await userEvent.pointer({ keys: "[MouseRight]", target: canvas.getByRole("button", { name: "web-7d9f" }) });
    const menu = await canvas.findByRole("menu");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(labels(menu)).toEqual(["Copy name", "Copy namespace/name"]);

    // A click from code, so the menu stays open as the detail mounts.
    canvas.getByRole("button", { name: "Show the detail" }).click();
    await waitFor(() => expect(labels(menu)).toContain("Delete"), { timeout: 5000 });
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Delete" }));
    const dialog = await canvas.findByRole("dialog");
    await expect(dialog).toHaveTextContent("Pod in shop");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete pod" }));
    await waitFor(() => expect(deletes).toHaveBeenCalledWith(expect.objectContaining({ namespace: "shop", name: "web-7d9f" })));
    await expect(deletes).not.toHaveBeenCalledWith(expect.objectContaining({ namespace: "other" }));
  },
};
