import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { ErrorBoundary } from "./ErrorBoundary";

// Throws until the story fixes it, like a section that reads a field the API left null.
const hpa = { metrics: null as string[] | null };
function Metrics() {
  return <p>{hpa.metrics!.join(", ")}</p>;
}

const meta = {
  title: "Molecules/ErrorBoundary",
  component: ErrorBoundary,
  args: { children: <Metrics /> },
  beforeEach: () => {
    hpa.metrics = null;
  },
} satisfies Meta<typeof ErrorBoundary>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The error shows in place of the view; Reload mounts the view again. */
export const Crashed: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(/This view crashed.*null/);
    hpa.metrics = ["cpu 40%"];
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }));
    await expect(canvas.getByText("cpu 40%")).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};
