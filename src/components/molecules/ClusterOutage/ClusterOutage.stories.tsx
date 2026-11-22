import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ClusterOutage } from "./ClusterOutage";

// Sample data: the watch of homelab failed four times in a row, the last 8 s before its next try.
const NOW = Date.UTC(2026, 10, 21, 14, 5, 40);

const meta = {
  title: "Molecules/ClusterOutage",
  component: ClusterOutage,
  args: {
    cluster: "homelab",
    outage: {
      error: { kind: "failed", message: "error trying to connect: dial tcp 10.0.100.10:6443: connect: no route to host" },
      attempt: 4,
      since: NOW - 3 * 60_000,
      retryAt: NOW + 7_200,
    },
    now: NOW,
    stale: true,
    onRetry: fn(),
    onSignIn: fn(),
  },
} satisfies Meta<typeof ClusterOutage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Unreachable: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Cannot reach homelab");
    await expect(canvas.getByText(/no route to host/)).toBeVisible();
    await expect(canvas.getByText(/^Next try in 8 s \(try 5\)\. You are seeing data from \d\d:\d\d:\d\d, read-only/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Sign in again" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Retry now" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};

export const SignInExpired: Story = {
  args: {
    cluster: "work-staging",
    outage: {
      error: { kind: "login", message: "Error when retrieving token from sso: Token has expired and refresh failed" },
      attempt: 1,
      since: NOW - 40_000,
      retryAt: NOW - 500,
    },
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Sign-in expired for work-staging");
    // The exec plugin's own words, as it printed them.
    await expect(canvas.getByText("Error when retrieving token from sso: Token has expired and refresh failed")).toBeVisible();
    await expect(canvas.getByText(/^Trying again \(try 2\)\..*Other clusters keep working\.$/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Sign in again" }));
    await expect(args.onSignIn).toHaveBeenCalled();
  },
};

export const SignInFailed: Story = {
  args: { ...SignInExpired.args, signInError: "Error when retrieving token from sso: the browser was closed" },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("alert")[1]).toHaveTextContent("the browser was closed");
  },
};

export const NothingShownYet: Story = {
  args: { stale: false },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText(/You are seeing data from/)).toBeNull();
  },
};
