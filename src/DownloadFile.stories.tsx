import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { DownloadFile, formatSize, type Downloaded } from "./DownloadFile";

type Asked = { id: number; path: string; container: string; progress: Channel<{ received: number; size: number }> };
let asked: Asked;
let finish: (file: Downloaded | null) => void;
let refuse: (reason: { kind: string; message: string }) => void;
const cancelled = fn();

const meta = {
  title: "Pages/DownloadFile",
  component: DownloadFile,
  args: { context: "k3d", namespace: "shop", pod: "api-1", containers: ["api", "proxy"], cluster: "homelab", environment: "development", onDone: fn(), onClose: fn() },
  beforeEach: () => {
    cancelled.mockClear();
    mockIPC((cmd, args) => {
      if (cmd === "cancel_download") return cancelled((args as { id: number }).id);
      if (cmd !== "download_file") throw new Error(`unexpected ${cmd}`);
      asked = args as Asked;
      return new Promise((resolve, reject) => ([finish, refuse] = [resolve, reject]));
    });
    return clearMocks;
  },
} satisfies Meta<typeof DownloadFile>;
export default meta;
type Story = StoryObj<typeof meta>;

const start = async (canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"]) => {
  await userEvent.type(canvas.getByRole("textbox", { name: "Path in the container" }), "/var/log/app.log");
  await userEvent.click(canvas.getByRole("button", { name: "Choose where to save" }));
};

export const Downloads: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Container" }), "proxy");
    await start(canvas);
    await expect(asked).toMatchObject({ path: "/var/log/app.log", container: "proxy" });
    asked.progress.onmessage({ received: 12_300_000, size: 80_000_000 });
    await waitFor(() => expect(canvas.getByRole("dialog")).toHaveTextContent("12.3 MB of 80 MB"));
    await expect(canvas.getByRole("progressbar", { name: "Download" })).toHaveAttribute("value", "12300000");
    finish({ size: 80_000_000, warning: null });
    await waitFor(() => expect(args.onDone).toHaveBeenCalledWith("/var/log/app.log", { size: 80_000_000, warning: null }));
    await expect(formatSize(999)).toBe("999 B");
    await expect(formatSize(0)).toBe("0 B");
  },
};

export const Cancelled: Story = {
  play: async ({ canvas, args }) => {
    await start(canvas);
    await userEvent.click(await canvas.findByRole("button", { name: "Cancel download" }));
    await expect(cancelled).toHaveBeenCalledWith(asked.id);
    await expect(args.onClose).toHaveBeenCalled();
    finish(null);
    await expect(args.onDone).not.toHaveBeenCalled();
  },
};

/** The dialog keeps the path, so another container is one choice away; leaving the save dialog is no failure. */
export const NoTar: Story = {
  play: async ({ canvas }) => {
    await start(canvas);
    refuse({ kind: "failed", message: "The container api has no tar, which a download needs." });
    await waitFor(() => expect(canvas.getByRole("alert")).toHaveTextContent("has no tar"));
    await userEvent.click(canvas.getByRole("button", { name: "Choose where to save" }));
    finish(null);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Choose where to save" })).toBeEnabled());
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.getByRole("textbox", { name: "Path in the container" })).toHaveValue("/var/log/app.log");
  },
};
