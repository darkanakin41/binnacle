import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { newerThan, RELEASES } from "../../../changelog";
import { ReleaseNotes } from "./ReleaseNotes";

// The bundled notes, so the stories show what the app ships. A static page: no loading or error state.
const meta = {
  title: "Organisms/ReleaseNotes",
  component: ReleaseNotes,
  args: { title: "What's new", releases: newerThan(RELEASES, "0.5.0", "0.6.0"), onFullChangelog: fn() },
} satisfies Meta<typeof ReleaseNotes>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens on the first launch after an update, with the versions since the last one the user ran. */
export const WhatsNew: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "What's new" })).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 2, name: /^Version 0\.6\.0/ })).toBeVisible();
    await expect(canvas.queryByRole("heading", { level: 2, name: /^Version 0\.5\.0/ })).toBeNull();
    await expect(canvas.getAllByRole("heading", { level: 3, name: "Features" })[0]).toBeVisible();
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Full changelog" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onFullChangelog).toHaveBeenCalledOnce();
    // The commit links come next in the tab order.
    await userEvent.tab();
    await expect(canvas.getByRole("link", { name: "a65bba5" })).toHaveFocus();
  },
};

export const FullChangelog: Story = {
  args: { title: "Changelog", releases: RELEASES, onFullChangelog: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(
      RELEASES.map(({ version, date }) => `Version ${version} ${date}`),
    );
    await expect(canvas.queryByRole("button", { name: "Full changelog" })).toBeNull();
  },
};

/** A development build, whose version has no bundled notes. */
export const NoNotes: Story = {
  args: { releases: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("This build has no release notes for these versions.")).toBeVisible();
  },
};

/** The notes render as text: markup in them shows as written, and only http and https links become links. */
export const Markup: Story = {
  args: {
    releases: [
      {
        version: "9.9.9",
        date: "2026-11-27",
        notes: '### Features\n\n* **x:** <img src=x onerror="alert(1)"> ([a](javascript:alert(1)))\n\nA closing line.',
      },
    ],
  },
  play: async ({ canvasElement, canvas }) => {
    await expect(canvasElement.querySelector("img")).toBeNull();
    await expect(canvas.queryByRole("link")).toBeNull();
    await expect(canvas.getByText(/<img src=x/)).toBeVisible();
    await expect(canvas.getByText("A closing line.")).toBeVisible();
  },
};
