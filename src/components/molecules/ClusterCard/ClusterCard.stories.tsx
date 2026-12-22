import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { ClusterCard, type Snapshot } from "./ClusterCard";

// Sample data: a homelab k3s cluster last opened two minutes before `now`.
const NOW = Date.UTC(2026, 10, 21, 12, 0);
const SNAPSHOT: Snapshot = {
  version: "v1.31.4+k3s1",
  distribution: "k3s",
  nodesReady: 3,
  nodes: 4,
  latencyMs: 40,
  namespaces: 14,
  pods: 64,
  unhealthy: 8,
  // An HPA at its maximum is shown in the sidebar, never counted as unhealthy.
  problems: {
    "/Pod": { status: "fail", count: 6 },
    "/Node": { status: "unk", count: 1 },
    "cert-manager.io/Certificate": { status: "pend", count: 1 },
    "autoscaling/HorizontalPodAutoscaler": { status: "limit", count: 2 },
  },
  metricsApi: true,
  argoCd: true,
  lastConnected: NOW - 2 * 60_000,
};

const meta = {
  title: "Molecules/ClusterCard",
  component: ClusterCard,
  args: {
    cluster: { context: "homelab", server: "https://10.0.100.10:6443", source: null, snapshot: SNAPSHOT },
    reach: { state: "reachable", probe: { ...SNAPSHOT, nodesReady: 4, latencyMs: 31 } },
    favourite: true,
    opening: false,
    now: NOW,
    onOpen: fn(),
    onRetry: fn(),
    onToggleFavourite: fn(),
  },
  decorators: [(Story) => <ul style={{ width: 420, listStyle: "none", padding: 0 }}>{Story()}</ul>],
} satisfies Meta<typeof ClusterCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Reachable: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("Reachable · 31 ms")).toBeVisible();
    await expect(canvas.getByText("4 of 4 ready")).toBeVisible();
    await expect(canvas.getByText("Snapshot as of 2 min ago, version and nodes live")).toBeVisible();
    const unhealthy = canvas.getByText("Unhealthy").nextElementSibling!;
    await expect(unhealthy).toHaveTextContent("8");
    await expect(unhealthy.querySelector("svg")?.getAttribute("style")).toContain("var(--fail)");
    await userEvent.click(canvas.getByRole("button", { name: "Open" }));
    await expect(args.onOpen).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Pin homelab", pressed: true }));
    await expect(args.onToggleFavourite).toHaveBeenCalled();
  },
};

export const Probing: Story = {
  args: { reach: { state: "probing" }, favourite: false },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Checking")).toBeVisible();
    await expect(canvas.getByText("3 of 4 ready")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Pin homelab", pressed: false })).toBeVisible();
  },
};

export const Unreachable: Story = {
  args: {
    cluster: { context: "lab-backup", server: "https://10.0.100.40:6443", source: null, snapshot: { ...SNAPSHOT, lastConnected: NOW - 6 * 24 * 3_600_000 } },
    reach: { state: "unreachable", message: "error trying to connect: tcp connect error: No route to host" },
    favourite: false,
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("Snapshot as of 6 d ago")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(args.onRetry).toHaveBeenCalled();
    await expect(args.onOpen).not.toHaveBeenCalled();
    await expect(canvas.queryByRole("button", { name: /^Open/ })).toBeNull();
  },
};

export const SignInExpired: Story = {
  args: {
    cluster: { context: "work-staging", server: "https://staging.eks.example", source: "/home/me/.kube/work.yaml", snapshot: { ...SNAPSHOT, distribution: "EKS", version: "v1.30.5-eks-ce1d5eb" } },
    reach: { state: "signin", message: "Error loading SSO Token: Token for work has expired" },
    favourite: false,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sign-in expired")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Sign in again" })).toBeVisible();
  },
};

export const NeverConnected: Story = {
  args: {
    cluster: { context: "work-int", server: "https://int.eks.example", source: "/home/me/.kube/work.yaml", snapshot: null },
    reach: undefined,
    favourite: false,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Never connected")).toBeVisible();
    await expect(canvas.getByText(/No snapshot yet/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Connect" })).toBeEnabled();
  },
};

export const Production: Story = {
  args: {
    cluster: { context: "arn:aws:eks:eu-west-1:1:cluster/prod", server: "https://prod.eks.example", auth: "Exec plugin: aws", source: null, snapshot: SNAPSHOT },
    settings: { name: "work-prod", colour: "#e6a35c", environment: "production" },
    favourite: false,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: /^work-prod/ })).toHaveTextContent("work-prodPROD");
    await expect(canvas.getByText(/^arn:aws:eks:eu-west-1:1:cluster\/prod · /)).toHaveTextContent("Exec plugin: aws");
    await expect(canvas.getByRole("button", { name: "Pin work-prod" })).toBeVisible();
  },
};

/** No environment set by hand: the context name marks it as production. */
export const ProductionByName: Story = {
  args: { cluster: { context: "work-prod", server: "https://prod.eks.example", source: null, snapshot: SNAPSHOT }, settings: undefined, favourite: false },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: /^work-prod/ })).toHaveTextContent("work-prodPROD");
  },
};

export const Opening: Story = {
  args: { opening: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Open" })).toBeDisabled();
  },
};
