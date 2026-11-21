import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ANYWHERE, REGION_HINTS } from "../../../keyboard/keys";
import { StatusBar } from "./StatusBar";

// The status bar only shows hints: it has no hover, focus, disabled, loading or error state.
const meta = {
  title: "Organisms/StatusBar",
  component: StatusBar,
  args: { hints: [...(REGION_HINTS.sidebar ?? []), ...ANYWHERE] },
} satisfies Meta<typeof StatusBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("contentinfo")).toHaveTextContent(":Go to kind");
    await expect(canvas.getByText("Next area")).toBeVisible();
    // The hints take no focus: F6 and Tab never stop on the status bar.
    await expect(canvasElement.querySelector("button, a, input, [tabindex]")).toBeNull();
  },
};

/** More hints than fit: the bar clips them instead of wrapping onto a second line. */
export const ManyHints: Story = {
  args: { hints: Array.from({ length: 30 }, (_, i) => ({ keys: ["Ctrl", String(i)], label: `Action number ${i}` })) },
  decorators: [(Story) => <div style={{ width: 390 }}>{Story()}</div>],
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("contentinfo");
    await expect(bar.scrollWidth).toBeGreaterThan(bar.clientWidth);
    await expect(bar.getBoundingClientRect().height).toBeLessThan(40);
  },
};
