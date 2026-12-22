import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { kindIcon } from "../Sidebar/Sidebar";
import { CommandPalette } from "./CommandPalette";

const homelab = { name: "homelab", environment: "development" } as const;

// Sample data from the "Command palette" prototype.
const meta = {
  title: "Organisms/CommandPalette",
  component: CommandPalette,
  args: {
    open: true,
    value: "open-web",
    highlight: "open-web",
    scope: "in all clusters",
    groups: [
      {
        title: "Resources",
        items: [
          {
            id: "1",
            label: "open-webui-6c8d9b7f4-q7m2x",
            detail: "Pod \u00b7 apps",
            icon: kindIcon("/Pod"),
            health: { status: "fail", text: "CrashLoop" },
            cluster: homelab,
          },
          {
            id: "2",
            label: "open-webui",
            detail: "Deployment \u00b7 apps",
            icon: kindIcon("apps/Deployment"),
            health: { status: "ok", text: "0/1 ready" },
            cluster: homelab,
          },
          {
            id: "4",
            label: "open-webui",
            detail: "IngressRoute \u00b7 apps \u00b7 chat.home.arpa",
            icon: kindIcon("traefik.io/IngressRoute"),
            cluster: homelab,
          },
          {
            id: "3",
            label: "open-webui-gateway",
            detail: "Deployment \u00b7 ml-platform",
            icon: kindIcon("apps/Deployment"),
            health: { status: "ok", text: "3/3 ready" },
            cluster: { name: "work-prod", environment: "production" },
          },
          {
            id: "5",
            label: "open-webui-lab",
            detail: "Pod \u00b7 apps",
            icon: kindIcon("/Pod"),
            health: { status: "ok", text: "Running" },
            cluster: { name: "kind-lab", environment: "none" },
          },
        ],
      },
      { title: "Commands", items: [{ id: "keys", label: "Show all keys", keys: ["?"] }] },
    ],
    onChange: fn(),
    onPick: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof CommandPalette>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, args }) => {
    const search = canvas.getByRole("combobox", { name: "Search or run a command" });
    await expect(canvas.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await expect(search).toHaveFocus();
    await expect(canvas.getByRole("option", { name: /open-webui-6c8d9b7f4-q7m2x/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.type(search, "u");
    await expect(args.onChange).toHaveBeenCalledWith("open-webu");
  },
};

export const RowShowsKindHealthAndEnvironment: Story = {
  play: async ({ canvas }) => {
    const pod = canvas.getByRole("option", { name: /open-webui-6c8d9b7f4-q7m2x/ });
    await expect(pod).toHaveTextContent("Pod \u00b7 apps");
    await expect(pod).toHaveTextContent("CrashLoop");
    await expect(pod.querySelector(".pal-icon svg")).not.toBeNull();
    await expect(pod.querySelector(".env.development")).toHaveTextContent("DEV");
    const gateway = canvas.getByRole("option", { name: /open-webui-gateway/ });
    await expect(gateway.querySelector(".env.production")).toHaveTextContent("PROD");
    // A cluster with no environment shows its name instead.
    await expect(canvas.getByRole("option", { name: /open-webui-lab/ })).toHaveTextContent("kind-lab");
    // An IngressRoute shows its host and no status.
    const route = canvas.getByRole("option", { name: /chat\.home\.arpa/ });
    await expect(route.querySelector(".pal-st")).toBeNull();
    await expect(canvas.getByRole("dialog").querySelector(".pal-q svg")).not.toBeNull();
  },
};

export const ArrowsAndEnter: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{ArrowUp}");
    const gateway = canvas.getByRole("option", { name: /open-webui-gateway/ });
    await expect(gateway).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("combobox")).toHaveAttribute("aria-activedescendant", gateway.id);
    await userEvent.keyboard("{Enter}");
    await expect(args.onPick).toHaveBeenCalledWith(args.groups[0].items[3]);
  },
};

export const ClickPicks: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("option", { name: /Show all keys/ }));
    await expect(args.onPick).toHaveBeenCalledWith(args.groups[1].items[0]);
  },
};

export const EscapeCloses: Story = {
  play: async ({ canvas, args }) => {
    // Synthetic key events do not reach the browser's own Escape handling, so fire the event it would send.
    canvas.getByRole("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Empty: Story = {
  args: { value: "", highlight: "", groups: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Type to search.")).toBeVisible();
    await expect(canvas.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");
  },
};

/** The search says what it covered, and offers the rest. */
export const NoMatch: Story = {
  args: { value: "nothing-here", groups: [], covered: "Searched Pods, Deployments and Services.", widen: { label: "Search all 64 kinds", run: fn() } },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("Nothing matches.")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Searched Pods, Deployments and Services.");
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Search all 64 kinds" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.widen!.run).toHaveBeenCalledOnce();
    await expect(canvas.getByRole("combobox")).toHaveFocus();
  },
};

export const Loading: Story = {
  args: { groups: [], busy: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Searching...")).toBeVisible();
    await expect(canvas.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
  },
};

export const WithError: Story = {
  args: { error: "homelab: pods is forbidden" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("forbidden");
  },
};

export const Commands: Story = {
  args: {
    value: "> theme",
    highlight: "theme",
    scope: undefined,
    groups: [
      {
        title: "Commands",
        items: [
          { id: "t1", label: "Choose theme: Compass light" },
          { id: "t2", label: "Choose theme: Beacon dark" },
        ],
      },
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("option")).toHaveLength(2);
  },
};

export const ActionsOnTheSelectedPod: Story = {
  args: {
    value: "",
    highlight: undefined,
    groups: [
      {
        title: "Actions on the selected pod",
        items: [
          { id: "action:logs", label: "Logs: pod/open-webui-6c8d9b7f4-q7m2x", keys: ["l"] },
          { id: "action:edit", label: "Edit YAML: pod/open-webui-6c8d9b7f4-q7m2x", keys: ["e"] },
          { id: "action:forward", label: "Port forward: pod/open-webui-6c8d9b7f4-q7m2x", keys: ["f"] },
          { id: "action:delete", label: "Delete: pod/open-webui-6c8d9b7f4-q7m2x", keys: ["Ctrl", "D"] },
        ],
      },
      { title: "Commands", items: [{ id: "keys", label: "Show all keys", keys: ["?"] }] },
    ],
  },
  play: async ({ canvas, args }) => {
    const group = canvas.getByRole("group", { name: "Actions on the selected pod" });
    const logs = within(group).getByRole("option", { name: /Logs: pod\/open-webui/ });
    await expect(logs).toHaveAttribute("aria-selected", "true");
    await expect(within(logs).getByText("l")).toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(args.onPick).toHaveBeenCalledWith(args.groups[0].items[1]);
  },
};
