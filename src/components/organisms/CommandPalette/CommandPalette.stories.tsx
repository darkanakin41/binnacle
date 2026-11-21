import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { CommandPalette } from "./CommandPalette";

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
          { id: "1", label: "open-webui-6c8d9b7f4-q7m2x", detail: "Pod in apps", cluster: "homelab" },
          { id: "2", label: "open-webui", detail: "Deployment in apps", cluster: "homelab" },
          { id: "3", label: "open-webui-gateway", detail: "Deployment in ml-platform", cluster: "work-prod" },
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

export const ArrowsAndEnter: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{ArrowUp}");
    const gateway = canvas.getByRole("option", { name: /open-webui-gateway/ });
    await expect(gateway).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("combobox")).toHaveAttribute("aria-activedescendant", gateway.id);
    await userEvent.keyboard("{Enter}");
    await expect(args.onPick).toHaveBeenCalledWith(args.groups[0].items[2]);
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

export const NoMatch: Story = {
  args: { value: "nothing-here", groups: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Nothing matches.")).toBeVisible();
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
