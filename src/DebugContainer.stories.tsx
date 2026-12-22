import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { DebugContainer } from "./DebugContainer";

const start = fn();
const meta = {
  title: "Pages/DebugContainer",
  component: DebugContainer,
  args: { context: "k3d", namespace: "shop", pod: "api-1", containers: ["api", "proxy"], cluster: "homelab", environment: "production", onStarted: fn(), onClose: fn() },
  beforeEach: () => {
    start.mockReset();
    mockIPC((cmd, args) => {
      if (cmd === "start_debug") return start(args);
      throw new Error(`unexpected ${cmd}`);
    });
    return clearMocks;
  },
} satisfies Meta<typeof DebugContainer>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The image and the container are the user's choice, and the dialog says that the container stays. */
export const Starts: Story = {
  play: async ({ canvas, args }) => {
    start.mockResolvedValue("debugger-1");
    const dialog = canvas.getByRole("dialog", { name: "Debug pod api-1" });
    await expect(dialog).toHaveTextContent("Kubernetes cannot remove it: it stays in the pod, idle, until the pod is deleted.");
    const image = canvas.getByRole("textbox", { name: "Image" });
    await userEvent.clear(image);
    await userEvent.click(canvas.getByRole("button", { name: "Start debug container" }));
    await expect(canvas.getByRole("alert")).toHaveTextContent("Enter an image.");
    await expect(start).not.toHaveBeenCalled();
    await userEvent.type(image, "nicolaka/netshoot");
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Beside container" }), "proxy");
    await userEvent.click(canvas.getByRole("button", { name: "Start debug container" }));
    await expect(start).toHaveBeenCalledWith({ context: "k3d", namespace: "shop", pod: "api-1", target: "proxy", image: "nicolaka/netshoot" });
    await waitFor(() => expect(args.onStarted).toHaveBeenCalledWith("debugger-1"));
  },
};

export const NotStarted: Story = {
  args: { environment: "development" },
  play: async ({ canvas }) => {
    start.mockRejectedValue({ kind: "failed", message: "The debug container debugger-1 did not start: ErrImagePull: not found" });
    await userEvent.click(canvas.getByRole("button", { name: "Start debug container" }));
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent("ErrImagePull: not found"));
    await expect(canvas.getByRole("button", { name: "Start debug container" })).toBeEnabled();
  },
};
