import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import type { Snapshot } from "../ClusterCard/ClusterCard";
import { ClusterStrip } from "./ClusterStrip";

// Sample data: three connected clusters, one whose AWS SSO session expired.
const snapshot = (extra: Partial<Snapshot>): Snapshot => ({
  version: "v1.31.4+k3s1",
  distribution: "k3s",
  nodesReady: 4,
  nodes: 4,
  latencyMs: 30,
  namespaces: 9,
  pods: 64,
  unhealthy: 0,
  problems: {},
  metricsApi: true,
  argoCd: true,
  lastConnected: 0,
  ...extra,
});

const meta = {
  title: "Molecules/ClusterStrip",
  component: ClusterStrip,
  args: {
    clusters: [
      { context: "homelab", server: null, source: null, snapshot: snapshot({ unhealthy: 8 }) },
      { context: "work-staging", server: null, source: null, snapshot: snapshot({ distribution: "EKS", version: "v1.30.5", pods: 212 }) },
      { context: "work-prod", server: null, source: null, snapshot: snapshot({ distribution: "EKS", version: "v1.30.5", nodesReady: 12, nodes: 12, pods: 418 }) },
    ],
    settings: { homelab: { environment: "development" }, "work-staging": { environment: "staging" }, "work-prod": { environment: "production" } },
    reach: {
      homelab: { state: "reachable", probe: snapshot({ latencyMs: 31 }) },
      "work-staging": { state: "signin", message: "AWS SSO session expired" },
      "work-prod": { state: "reachable", probe: snapshot({ distribution: "EKS", version: "v1.30.5", nodesReady: 12, nodes: 12, latencyMs: 84 }) },
    },
    current: "homelab",
    onSelect: fn(),
  },
} satisfies Meta<typeof ClusterStrip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ThreeClusters: Story = {
  play: async ({ canvas, args }) => {
    const [homelab, staging, prod] = canvas.getAllByRole("button");
    await expect(homelab).toHaveAttribute("aria-current", "true");
    await expect(homelab).toHaveTextContent("8 unhealthy4/4 nodes64 podsAPI 31 ms");
    await expect(staging).toHaveTextContent("Sign-in needed");
    await expect(prod).toHaveTextContent("Healthy12/12 nodes418 podsAPI 84 ms");
    await userEvent.click(prod);
    await expect(args.onSelect).toHaveBeenCalledWith("work-prod");
  },
};
