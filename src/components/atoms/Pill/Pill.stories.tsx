import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { STATUS, type Status } from "../../../theme/status";
import { Pill } from "./Pill";

// A pill shows a status and is not interactive: it has no hover, selected, focus, disabled or loading state.
// Failed is its error state.
const meta = { title: "Atoms/Pill", component: Pill, args: { status: "ok" } } satisfies Meta<typeof Pill>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EveryStatus: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {(Object.keys(STATUS) as Status[]).map((s) => (
        <Pill key={s} status={s} />
      ))}
    </div>
  ),
};

export const Failed: Story = {
  args: { status: "fail", children: "CrashLoopBackOff" },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("CrashLoopBackOff")).toBeVisible();
  },
};
