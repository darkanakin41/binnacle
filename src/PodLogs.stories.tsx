import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { PodLogs } from "./PodLogs";

/** The pods the mocked cluster lists. */
let pods: object[];
const opened = fn();

const meta = {
  title: "Pages/PodLogs",
  component: PodLogs,
  args: { context: "k3d", namespace: "shop", label: "job/backup-manual-1", selector: "job-name=backup-manual-1", containers: ["dump"] },
  decorators: [(Story) => <div style={{ width: 640, height: 320 }}>{Story()}</div>],
  beforeEach: () => {
    pods = [];
    opened.mockClear();
    mockIPC((cmd, args) => {
      if (cmd === "log_pods") return pods;
      if (cmd === "open_logs") {
        opened((args as { pods: string[] }).pods);
        return 1;
      }
      if (cmd === "log_window" || cmd === "close_logs") return null;
      throw new Error(`unexpected ${cmd}`);
    });
    return clearMocks;
  },
} satisfies Meta<typeof PodLogs>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The logs of a Job just made wait for its pod. */
export const WaitsForThePod: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No lines yet.")).toBeVisible();
    await expect(opened).not.toHaveBeenCalled();
    pods = [{ name: "backup-manual-1-x", created: "2026-12-01T00:00:00Z", node: "n", status: "pend", problem: false }];
    await waitFor(() => expect(opened).toHaveBeenCalledWith(["backup-manual-1-x"]), { timeout: 5000 });
  },
};
