import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { Snapshot } from "../../molecules/ClusterCard/ClusterCard";
import { Home } from "./Home";

// Sample data: a homelab kubeconfig and a work file added on Home, as `list_clusters` returns them, with names, colours,
// environments and folders from Settings > Clusters.
const NOW = Date.UTC(2026, 10, 21, 12, 0);
const snapshot = (minutesAgo: number, extra: Partial<Snapshot> = {}): Snapshot => ({
  version: "v1.31.4+k3s1",
  distribution: "k3s",
  nodesReady: 3,
  nodes: 3,
  latencyMs: 30,
  namespaces: 9,
  pods: 41,
  unhealthy: 0,
  problems: {},
  metricsApi: true,
  argoCd: false,
  lastConnected: NOW - minutesAgo * 60_000,
  ...extra,
});
const WORK = "/home/me/.kube/work.yaml";

const meta = {
  title: "Organisms/Home",
  component: Home,
  args: {
    clusters: [
      { context: "homelab", server: "https://10.0.100.10:6443", source: null, snapshot: snapshot(2, { argoCd: true, unhealthy: 8, problems: { "/Pod": { status: "fail", count: 8 } } }) },
      { context: "lab-backup", server: "https://10.0.100.40:6443", source: null, snapshot: snapshot(6 * 24 * 60) },
      { context: "work-staging", server: "https://staging.eks.example", source: WORK, snapshot: snapshot(24 * 60, { distribution: "EKS", version: "v1.30.5-eks-ce1d5eb" }) },
      { context: "work-int", server: "https://int.eks.example", source: WORK, snapshot: null },
    ],
    settings: {
      homelab: { name: "Homelab", colour: "#5fc9a8", environment: "development" },
      "work-staging": { group: "Work", colour: "#e6a35c", environment: "staging" },
      "work-int": { group: "Work" },
    },
    favourites: ["homelab"],
    reach: {
      homelab: { state: "reachable", probe: snapshot(0) },
      "lab-backup": { state: "unreachable", message: "tcp connect error: No route to host" },
      "work-staging": { state: "signin", message: "Error loading SSO Token: Token for work has expired" },
    },
    adding: false,
    now: NOW,
    onOpen: fn(),
    onRetry: fn(),
    onToggleFavourite: fn(),
    onAdd: fn(),
    onConfirmPicked: fn(async () => {}),
    onCancelPicked: fn(),
    onCheckPaste: fn(async () => ({ contexts: ["lab"], commands: [] })),
    onPaste: fn(async () => {}),
  },
} satisfies Meta<typeof Home>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Grouped: Story = {
  play: async ({ canvas, args }) => {
    const names = (list: string) =>
      within(canvas.getByRole("list", { name: list }))
        .getAllByRole("heading")
        .map((heading) => heading.textContent);
    await expect(names("Pinned")).toEqual(["HomelabDEV"]);
    await expect(names("Kubeconfig")).toEqual(["lab-backup"]);
    await expect(names("Work")).toEqual(["work-stagingSTG", "work-intINT"]);
    await expect(canvas.getByText(/4 clusters/)).toHaveTextContent("4 clusters from 2 kubeconfig files · 1 reachable");
    await userEvent.click(canvas.getByRole("button", { name: "Add from kubeconfig" }));
    await expect(args.onAdd).toHaveBeenCalled();
  },
};

/** A chosen file is added only after the user saw the commands it runs. */
export const FilePicked: Story = {
  args: { picked: { path: "/home/me/lab.yaml", contexts: ["lab"], commands: [{ user: "me", command: "kubectl oidc-login get-token" }] } },
  play: async ({ canvas, args }) => {
    const review = within(canvas.getByRole("region", { name: "Review the kubeconfig" }));
    await expect(review.getByRole("status")).toHaveTextContent("Adds the context lab. Binnacle reads /home/me/lab.yaml and does not change it.");
    await expect(review.getByRole("list")).toHaveTextContent("kubectl oidc-login get-token");
    await userEvent.click(review.getByRole("button", { name: "Cancel" }));
    await expect(args.onCancelPicked).toHaveBeenCalled();
    await expect(args.onConfirmPicked).not.toHaveBeenCalled();
    await userEvent.click(review.getByRole("button", { name: "Add" }));
    await expect(args.onConfirmPicked).toHaveBeenCalled();
  },
};

export const Search: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search clusters" }), "work-");
    await expect(canvas.queryByRole("list", { name: "Pinned" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Connect" }));
    await expect(args.onOpen).toHaveBeenCalledWith("work-int");
    await userEvent.type(canvas.getByRole("searchbox"), "-nothing");
    await expect(canvas.getByText(/No cluster matches/)).toBeVisible();
  },
};

export const FirstRun: Story = {
  args: { clusters: [], favourites: [], reach: {} },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("heading", { name: "No kubeconfig found" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Choose a kubeconfig file" }));
    await expect(args.onAdd).toHaveBeenCalled();
    await expect(canvas.getByRole("link", { name: "How to get one for EKS, GKE or k3s" })).toHaveAttribute("href", expect.stringContaining("kubernetes.io"));
    await userEvent.click(canvas.getByRole("button", { name: "Paste a kubeconfig" }));
    await userEvent.click(canvas.getByRole("textbox", { name: "Kubeconfig" }));
    await userEvent.paste("apiVersion: v1");
    await userEvent.click(canvas.getByRole("button", { name: "Check" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Save and add" }));
    await expect(args.onPaste).toHaveBeenCalledWith("apiVersion: v1");
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(canvas.getByRole("button", { name: "Paste a kubeconfig" })).toBeVisible();
  },
};
