import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { environmentOf } from "../../../clusters";
import { ClusterTabs } from "./ClusterTabs";

// The tabs have no loading, disabled or error state: a cluster gets a tab once it is connected.
const CONTEXTS = ["work-prod", "work-staging", "work-int", "homelab-dev", "k3d-local"];

const meta = {
  title: "Organisms/ClusterTabs",
  component: ClusterTabs,
  args: { contexts: CONTEXTS, settings: { "k3d-local": { name: "Laptop" } }, current: "work-prod", onSelect: fn() },
  // The window the tabs sit in, framed as the app frames it.
  decorators: [
    (Story, { args }) => (
      <div className={`env-frame ${args.current ? environmentOf(args.current) : "none"}`} style={{ height: 120 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ClusterTabs>;
export default meta;
type Story = StoryObj<typeof meta>;

const frameWidth = (canvasElement: HTMLElement) =>
  getComputedStyle(canvasElement.querySelector(".env-frame")!, "::after").borderTopWidth;

export const Production: Story = {
  play: async ({ canvas, canvasElement }) => {
    const tab = canvas.getByRole("tab", { name: "PROD work-prod" });
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(frameWidth(canvasElement)).toBe("2px");
    await expect(getComputedStyle(canvas.getByRole("tablist"), "::before").height).toBe("4px");
  },
};

export const Staging: Story = {
  args: { current: "work-staging" },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("tab", { name: "STG work-staging" })).toHaveAttribute("aria-selected", "true");
    await expect(frameWidth(canvasElement)).toBe("0px");
  },
};

/** Many tabs scroll sideways, never up and down. */
export const ManyTabs: Story = {
  args: {
    contexts: [...CONTEXTS, ...Array.from({ length: 12 }, (_, i) => `homelab-dev-${i}`)],
    current: "work-staging",
  },
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("tablist");
    await expect(bar.scrollWidth).toBeGreaterThan(bar.clientWidth);
    await expect(bar.scrollHeight).toBe(bar.clientHeight);
  },
};

export const Hover: Story = { parameters: { pseudo: { hover: true } } };

export const Integration: Story = { args: { current: "work-int" } };

export const Development: Story = { args: { current: "homelab-dev" } };

/** No tag, and the display name instead of the context. */
export const NoEnvironment: Story = {
  args: { current: "k3d-local" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { selected: true })).toHaveTextContent(/^Laptop$/);
  },
};

export const CtrlDigitPicksATab: Story = {
  play: async ({ args }) => {
    await userEvent.keyboard("{Control>}2{/Control}");
    await expect(args.onSelect).toHaveBeenLastCalledWith("work-staging");
    await userEvent.keyboard("{Control>}9{/Control}");
    await expect(args.onSelect).toHaveBeenCalledTimes(1);
  },
};

export const ArrowsMoveBetweenTabs: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("tab", { name: "PROD work-prod" })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect(args.onSelect).toHaveBeenLastCalledWith("k3d-local");
    await expect(canvas.getByRole("tab", { name: "Laptop" })).toHaveFocus();
  },
};
