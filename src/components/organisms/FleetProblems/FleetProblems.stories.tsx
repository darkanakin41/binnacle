import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import type { Concern, Overview } from "../../../overview";
import { FleetProblems } from "./FleetProblems";

// Sample data: the same Deployment is broken on two clusters, one of which did not answer its last read.
const AT = Date.UTC(2026, 11, 22, 12);
const WEB: Concern = {
  status: "fail",
  title: "web is out of memory",
  group: "apps",
  kind: "Deployment",
  namespace: "shop",
  name: "web",
  cause: "Container web reached its 256Mi memory limit (OOMKilled).",
  scope: "2 of 2 pods, 14 restarts",
  next: "Raise its memory limit, or find what uses the memory.",
  reason: "memory",
  pod: "web-1",
  fromMetrics: false,
};
const CAPACITY = { used: null, requested: 1, allocatable: 4 };
const read = (concerns: Concern[], failures: string[] = []) => {
  const overview: Overview = { concerns, failures, healthy: 131, metrics: false, cpu: CAPACITY, memory: CAPACITY, nodes: [], namespaces: [], workloads: [] };
  return { overview, notes: [...failures, "CPU throttling needs a PromQL source."] };
};

const meta = {
  title: "Organisms/FleetProblems",
  component: FleetProblems,
  args: {
    contexts: ["homelab", "work-prod", "work-staging", "garage", "lab", "edge"],
    settings: { "work-prod": { name: "prod-eu" } },
    reads: {
      homelab: { read: read([WEB]), at: AT },
      "work-prod": { read: read([WEB]), at: AT, error: "connect: no route to host" },
      "work-staging": { error: "No answer within 30 s." },
      garage: { reading: true },
      lab: { read: read([], ["Not checked: you may not list nodes."]), at: AT },
    },
    onRead: fn(),
    onOpen: fn(),
  },
} satisfies Meta<typeof FleetProblems>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A cluster that could not be read is named, and never reads as one without problems. */
export const SomeUnread: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getAllByRole("status")[0]).toHaveTextContent("2 problems on 2 of 6 clusters, reading 1, 2 could not be read, 1 not read yet");
    const [prod, staging] = canvas.getAllByRole("alert");
    await expect(prod).toHaveTextContent("Cannot read prod-eu");
    await expect(staging).toHaveTextContent("Cannot read work-stagingNo answer within 30 s.");
    await expect(canvas.queryByText(/Nothing needs attention/)).toBeNull();
    await expect(canvas.getByText("Nothing found, but some checks failed.")).toBeVisible();
    await expect(canvas.getByText("Not checked: you may not list nodes.")).toBeVisible();
    await expect(canvas.queryByText(/needs a PromQL source/)).toBeNull();

    // The same object on two clusters: each action names its cluster and opens there.
    await userEvent.click(canvas.getByRole("button", { name: "Open: Deployment web on prod-eu" }));
    await expect(args.onOpen).toHaveBeenCalledWith("work-prod", { group: "apps", kind: "Deployment", namespace: "shop", name: "web" }, "overview");

    await userEvent.click(canvas.getAllByRole("button", { name: "Retry" })[1]);
    await expect(args.onRead).toHaveBeenLastCalledWith("work-staging");
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await expect(args.onRead).toHaveBeenCalledTimes(7);
  },
};

export const AllHealthy: Story = {
  args: { contexts: ["homelab"], reads: { homelab: { read: read([]), at: AT } } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("0 problems on 0 of 1 cluster");
    await expect(canvas.getByText("Nothing needs attention: 131 objects checked.")).toBeVisible();
  },
};
