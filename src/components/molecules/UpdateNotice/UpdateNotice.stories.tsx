import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ANYWHERE } from "../../../keyboard/keys";
import { StatusBar } from "../../organisms/StatusBar/StatusBar";
import { UpdateNotice } from "./UpdateNotice";

const AVAILABLE = { version: "1.4.0", notes: "Fixes the log stream of restarted pods.", installable: true };

const meta = {
  title: "Molecules/UpdateNotice",
  component: UpdateNotice,
  args: { state: { available: AVAILABLE }, onInstall: fn(), onDismiss: fn() },
  // Shown where the app shows it: at the start of the status bar, before the key hints.
  render: (args) => <StatusBar hints={ANYWHERE} notice={<UpdateNotice {...args} />} onChangelog={fn()} onCheckUpdates={fn()} />,
} satisfies Meta<typeof UpdateNotice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Available: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("A new version is available: Binnacle 1.4.0");
    await userEvent.click(canvas.getByRole("button", { name: "Install and restart" }));
    await expect(args.onInstall).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Later" }));
    await expect(args.onDismiss).toHaveBeenCalled();
  },
};

/** A .deb, which its package manager updates: a link to the releases rather than an install. */
export const NotInstallable: Story = {
  args: { state: { available: { ...AVAILABLE, installable: false } } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Releases page" })).toHaveAttribute("href", "https://github.com/darkanakin41/binnacle/releases/latest");
    await expect(canvas.queryByRole("button", { name: "Install and restart" })).toBeNull();
  },
};

export const Downloading: Story = {
  args: { state: { downloading: AVAILABLE, downloaded: 3_500_000, total: 10_000_000 } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Downloading Binnacle 1.4.0: 35%");
    await expect(within(canvas.getByRole("status")).queryByRole("button")).toBeNull();
  },
};

/** A tampered download fails its signature check and is never installed. */
export const Failed: Story = {
  args: { state: { error: "the signature verification failed" } },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Update failed: the signature verification failed");
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(args.onDismiss).toHaveBeenCalled();
  },
};

/** After the palette's Check for updates found nothing newer. */
export const UpToDate: Story = {
  args: { state: { upToDate: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Binnacle is up to date");
  },
};
