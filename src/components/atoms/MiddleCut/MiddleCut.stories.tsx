import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { MiddleCut } from "./MiddleCut";

// Sample name. It is text: it has no hover, focus, disabled, loading or error state.
const NAME = "checkout-worker-7d9f8c6b5-xkuri";
const meta = { title: "Atoms/MiddleCut", component: MiddleCut, args: { text: NAME } } satisfies Meta<typeof MiddleCut>;
export default meta;
type Story = StoryObj<typeof meta>;

const part = (root: HTMLElement, name: "start" | "end") => root.querySelector<HTMLElement>(`.midcut-${name}`)!;

export const Fits: Story = {
  play: async ({ canvasElement }) => {
    await expect(part(canvasElement, "start").scrollWidth).toBe(part(canvasElement, "start").clientWidth);
  },
};

/** The end stays whole, and the full name stays in the tooltip and for screen readers. */
export const Cut: Story = {
  decorators: [(Story) => <div style={{ width: 120 }}>{Story()}</div>],
  play: async ({ canvas, canvasElement }) => {
    const [start, end] = [part(canvasElement, "start"), part(canvasElement, "end")];
    await expect(start.scrollWidth).toBeGreaterThan(start.clientWidth);
    await expect(end.scrollWidth).toBe(end.clientWidth);
    await expect(getComputedStyle(end, "::before").content).toBe('"-xkuri"');
    await expect(end.getBoundingClientRect().right).toBeLessThanOrEqual(canvasElement.querySelector(".midcut")!.getBoundingClientRect().right);
    await expect(canvas.getByTitle(NAME)).toHaveTextContent(NAME);
  },
};

export const Short: Story = {
  args: { text: "web" },
  play: async ({ canvas }) => {
    await expect(canvas.getByTitle("web")).toHaveTextContent("web");
  },
};
