import type { Meta, StoryObj } from "@storybook/react-vite";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Palette } from "./Palette";
import { remember } from "./recent";
import type { ServedKind } from "./components/organisms/Sidebar/kinds";

// Sample data: the kinds a cluster serves, and its objects by kind.
const served = (group: string, kind: string, plural: string, locked = false): ServedKind => ({ group, kind, plural, locked });
const KINDS = [
  served("", "Pod", "pods"),
  served("", "Service", "services"),
  served("", "ConfigMap", "configmaps"),
  served("", "Secret", "secrets", true),
  served("apps", "Deployment", "deployments"),
  served("policy", "PodDisruptionBudget", "poddisruptionbudgets"),
  served("example.com", "Widget", "widgets"),
];
const OBJECTS: Record<string, string[]> = { "/Pod": ["podinfo-1"], "apps/Deployment": ["podinfo"], "/ConfigMap": ["registry-ca"] };

let asked: string[][] = [];

const meta = {
  title: "Organisms/Palette",
  component: Palette,
  args: { open: true, onClose: fn(), contexts: ["homelab"], current: "homelab", commands: [{ id: "keys", label: "Show all keys", keys: ["?"], run: fn() }], onOpen: fn(), onOpenKind: fn() },
  beforeEach: () => {
    asked = [];
    localStorage.removeItem("binnacle.palette.recent");
    mockIPC((command, args) => {
      if (command === "sidebar_kinds") return KINDS;
      if (command !== "search_resources") return null;
      const { kinds, text } = args as { kinds: string[]; text: string };
      asked.push(kinds);
      if (kinds.includes("example.com/Widget")) throw { kind: "failed", message: "the server is currently unable to handle the request" };
      return kinds.flatMap((id) =>
        (OBJECTS[id] ?? []).filter((name) => name.includes(text)).map((name) => ({ group: id.split("/")[0], kind: id.split("/")[1], namespace: "apps", name, health: null })),
      );
    });
    return clearMocks;
  },
} satisfies Meta<typeof Palette>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A kind opens its list; its objects come after. */
export const KindsAndObjects: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.type(canvas.getByRole("combobox"), "pod");
    await expect(await canvas.findByRole("option", { name: /^podinfo-1/ })).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Searched Pods, Deployments and Services.");
    const kinds = within(canvas.getByRole("group", { name: "Kinds" })).getAllByRole("option");
    await expect(kinds.map((option) => option.textContent)).toEqual(["PodsKind \u00b7 po", "PDBsKind \u00b7 PodDisruptionBudget \u00b7 pdb \u00b7 policy"]);
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpenKind).toHaveBeenCalledWith("homelab", expect.objectContaining({ id: "/Pod", label: "Pods" }));
  },
};

/** No match in the pinned kinds: a search in every kind the user may list, which a failing list does not stop. */
export const SearchAllKinds: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.type(canvas.getByRole("combobox"), "registry");
    await expect(await canvas.findByText("Nothing matches.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Search all 6 kinds" }));
    const hit = await canvas.findByRole("option", { name: /^registry-ca/ });
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("Searched all 6 kinds."));
    await expect(canvas.getByRole("alert")).toHaveTextContent("Could not search Widgets.");
    await expect(asked.flat()).not.toContain("/Secret");
    await userEvent.click(hit);
    await expect(args.onOpen).toHaveBeenCalledWith({ context: "homelab", group: "", kind: "ConfigMap", namespace: "apps", name: "registry-ca" });
  },
};

export const RecentWhenEmpty: Story = {
  beforeEach: () => remember({ context: "homelab", group: "", kind: "Secret", namespace: "shop", name: "registry-lan" }),
  play: async ({ canvas }) => {
    const recent = within(canvas.getByRole("group", { name: "Recent" }));
    await expect(recent.getByRole("option")).toHaveTextContent("registry-lanSecret \u00b7 shop \u00b7 just now");
  },
};
