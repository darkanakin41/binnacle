import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ANYWHERE, REGION_HINTS } from "../../../keyboard/keys";
import { StatusBar } from "./StatusBar";

// Sample data: the version is not a real release.
const meta = {
  title: "Organisms/StatusBar",
  component: StatusBar,
  args: { hints: [...(REGION_HINTS.sidebar ?? []), ...ANYWHERE], version: "0.7.0", onChangelog: fn(), onCheckUpdates: fn() },
} satisfies Meta<typeof StatusBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, canvasElement, args }) => {
    await expect(canvas.getByRole("contentinfo")).toHaveTextContent(":Go to kind");
    await expect(canvas.getByRole("contentinfo")).toHaveTextContent("v0.7.0");
    await expect(canvas.getByText("Next area")).toBeVisible();
    // The hints take no focus: Tab stops only on the version and the update check.
    await expect(canvasElement.querySelectorAll("button, a, input, [tabindex]")).toHaveLength(2);
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Binnacle v0.7.0, show the changelog" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onChangelog).toHaveBeenCalled();
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Check for updates" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onCheckUpdates).toHaveBeenCalled();
  },
};

/** Before the app has read its version: only the update check shows. */
export const NoVersion: Story = {
  args: { version: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /Binnacle/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Check for updates" })).toBeVisible();
  },
};

/** More hints than fit: the bar clips them instead of wrapping onto a second line, and never clips the version. */
export const ManyHints: Story = {
  args: { hints: Array.from({ length: 30 }, (_, i) => ({ keys: ["Ctrl", String(i)], label: `Action number ${i}` })) },
  decorators: [(Story) => <div style={{ width: 390 }}>{Story()}</div>],
  play: async ({ canvas, canvasElement }) => {
    const bar = canvas.getByRole("contentinfo");
    const hints = canvasElement.querySelector(".hints")!;
    await expect(hints.scrollWidth).toBeGreaterThan(hints.clientWidth);
    await expect(bar.getBoundingClientRect().height).toBeLessThan(40);
    const end = canvas.getByRole("button", { name: "Check for updates" }).getBoundingClientRect().right;
    await expect(end).toBeLessThanOrEqual(bar.getBoundingClientRect().right);
    await expect(canvas.getByRole("button", { name: "Binnacle v0.7.0, show the changelog" }).getBoundingClientRect().left).toBeGreaterThanOrEqual(hints.getBoundingClientRect().right);
  },
};
