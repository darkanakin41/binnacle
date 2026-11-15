import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { STATUS, type Status } from "../../../theme/status";
import { StatusIcon } from "./StatusIcon";

// A status icon is not interactive: it has no hover, selected, focus, disabled, loading or error state.
const meta = { title: "Atoms/StatusIcon", component: StatusIcon, args: { status: "ok" } } satisfies Meta<
  typeof StatusIcon
>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EveryStatus: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 16 }}>
      {(Object.keys(STATUS) as Status[]).map((s) => (
        <StatusIcon key={s} status={s} label={STATUS[s].label} />
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("img").map((el) => el.getAttribute("aria-label"))).toEqual(
      Object.values(STATUS).map((s) => s.label),
    );
  },
};

export const Decorative: Story = {
  args: { status: "fail" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  },
};
