import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Sidebar } from "./Sidebar";
import { OVERVIEW, type ServedKind } from "./kinds";

// Sample data: the kinds a homelab cluster serves, as `sidebar_kinds` returns them.
const kind = (group: string, kind: string, plural: string, locked = false): ServedKind => ({ group, kind, plural, locked });
const KINDS = [
  OVERVIEW,
  kind("", "Node", "nodes"),
  kind("", "Namespace", "namespaces"),
  kind("", "Event", "events"),
  kind("", "Pod", "pods"),
  kind("apps", "Deployment", "deployments"),
  kind("apps", "StatefulSet", "statefulsets"),
  kind("apps", "DaemonSet", "daemonsets"),
  kind("batch", "Job", "jobs"),
  kind("", "ConfigMap", "configmaps"),
  kind("", "Secret", "secrets", true),
  kind("", "Service", "services"),
  kind("networking.k8s.io", "Ingress", "ingresses"),
  kind("", "PersistentVolumeClaim", "persistentvolumeclaims"),
  kind("rbac.authorization.k8s.io", "ClusterRole", "clusterroles", true),
  kind("traefik.io", "IngressRoute", "ingressroutes"),
  kind("traefik.io", "Middleware", "middlewares"),
  kind("cert-manager.io", "Certificate", "certificates"),
];

const meta = {
  title: "Organisms/Sidebar",
  component: Sidebar,
  args: {
    kinds: KINDS,
    pinned: ["/Pod", "apps/Deployment", "traefik.io/IngressRoute"],
    open: ["pinned", "workloads", "config", "custom", "crd:traefik.io"],
    rail: false,
    currentId: "/Pod",
    counts: { "/Pod": 64, "apps/Deployment": 31, "/ConfigMap": 71, "traefik.io/IngressRoute": 22 },
    problems: { "/Pod": { status: "fail", count: 3 }, "/Node": { status: "unk", count: 1 }, "cert-manager.io/Certificate": { status: "fail", count: 1 } },
    onToggleGroup: fn(),
    onToggleRail: fn(),
    onSelect: fn(),
  },
  render: function Render(args) {
    const [open, setOpen] = useState(args.open);
    const [rail, setRail] = useState(args.rail);
    const [current, setCurrent] = useState(args.currentId);
    return (
      <Sidebar
        {...args}
        open={open}
        rail={rail}
        currentId={current}
        onToggleGroup={(id) => {
          setOpen(open.includes(id) ? open.filter((other) => other !== id) : [...open, id]);
          args.onToggleGroup(id);
        }}
        onToggleRail={() => {
          setRail(!rail);
          args.onToggleRail();
        }}
        onSelect={(id) => {
          setCurrent(id);
          args.onSelect(id);
        }}
      />
    );
  },
  decorators: [(Story) => <div style={{ display: "flex", height: 560 }}>{Story()}</div>],
} satisfies Meta<typeof Sidebar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Expanded: Story = {
  play: async ({ canvas }) => {
    const nav = canvas.getByRole("navigation", { name: "Resources" });
    // A pinned kind shows under Pinned only, so one entry is current.
    await expect(within(nav).getAllByRole("button", { name: "Pods Failed 3" })).toHaveLength(1);
    await expect(within(nav).getAllByRole("button", { current: "page" }).map((entry) => entry.textContent)).toEqual(["Pods3"]);
    // The Overview comes before the groups.
    await expect(within(nav).getAllByRole("button")[2]).toHaveTextContent("Overview");
    await expect(canvas.getByRole("button", { name: "traefik.io" })).toHaveAttribute("aria-expanded", "true");
    await expect(canvas.getAllByRole("button", { name: "IngressRoutes 22" })).toHaveLength(1);
    // The Custom resources header counts the problems of every API group, collapsed or not.
    await expect(canvas.getByRole("button", { name: "Custom resources Failed 1" })).toBeVisible();
    // Kinds the cluster does not serve are hidden, and so are the groups left empty.
    await expect(canvas.queryByRole("button", { name: /ReplicaSets/ })).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Helm/ })).toBeNull();
  },
};

export const Collapsed: Story = {
  args: { open: [], pinned: ["apps/Deployment"] },
  play: async ({ canvas, args }) => {
    await expect(canvas.queryByRole("button", { name: /Deployments/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Workloads Failed 3" })).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(canvas.getByRole("button", { name: "Workloads Failed 3" }));
    await expect(args.onToggleGroup).toHaveBeenCalledWith("workloads");
    await expect(canvas.getByRole("button", { name: "StatefulSets" })).toBeVisible();
  },
};

/** A kind goes back to its group when it is unpinned. */
export const NothingPinned: Story = {
  args: { pinned: [] },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /^Pinned/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Pods Failed 3" })).toHaveAttribute("aria-current", "page");
    await expect(canvas.getByRole("button", { name: "Deployments 31" })).toBeVisible();
  },
};

/** An HPA at its maximum shows At limit, and a group adds it up only when nothing in it is unhealthy. */
export const AtLimit: Story = {
  args: {
    open: [],
    pinned: ["/Pod"],
    kinds: [...KINDS, kind("autoscaling", "HorizontalPodAutoscaler", "horizontalpodautoscalers")],
    problems: { "/Pod": { status: "fail", count: 3 }, "autoscaling/HorizontalPodAutoscaler": { status: "limit", count: 2 } },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Pinned Failed 3" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Config At limit 2" })).toBeVisible();
  },
};

/** A badge's tooltip names what it counts, where and as of when. */
export const BadgeTooltip: Story = {
  args: {
    open: ["pinned", "workloads"],
    problems: {
      "/Pod": { status: "fail", count: 2, title: "Pods: 2 with problems in default, live" },
      "batch/Job": { status: "fail", count: 1, title: "Jobs: 1 with problems in all namespaces, as of 14:02" },
    },
  },
  play: async ({ canvas }) => {
    const pods = canvas.getAllByRole("button", { name: "Pods Failed 2" })[0];
    await expect(within(pods).getByTitle("Pods: 2 with problems in default, live")).toHaveTextContent("2");
    const jobs = canvas.getByRole("button", { name: "Jobs Failed 1" });
    await expect(within(jobs).getByTitle("Jobs: 1 with problems in all namespaces, as of 14:02")).toBeVisible();
  },
};

export const IconRail: Story = {
  args: { rail: true },
  play: async ({ canvas, args }) => {
    await expect(canvas.queryByRole("button", { name: /Deployments/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Pinned, 3 problems" })).toHaveClass("cur");
    await expect(canvas.getByRole("button", { name: "Workloads" })).not.toHaveClass("cur");
    await userEvent.keyboard("{Control>}b{/Control}");
    await expect(args.onToggleRail).toHaveBeenCalledOnce();
    await expect(canvas.getByRole("button", { name: "Pods Failed 3" })).toBeVisible();
    await userEvent.keyboard("{Control>}b{/Control}");
    await expect(canvas.getByRole("button", { name: "Expand sidebar (Ctrl B)" })).toBeVisible();
  },
};

export const LockedKind: Story = {
  args: { open: ["config"], currentId: undefined },
  play: async ({ canvas, args }) => {
    const secrets = canvas.getByRole("button", { name: "Secrets no access" });
    await userEvent.click(secrets);
    // A locked kind still opens, to say why the user cannot list it.
    await expect(args.onSelect).toHaveBeenCalledWith("/Secret");
  },
};

export const KindFinder: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.keyboard(":");
    const finder = canvas.getByRole("combobox", { name: "Go to kind" });
    await expect(finder).toHaveFocus();
    await userEvent.type(finder, "middle");
    await expect(within(canvas.getByRole("listbox", { name: "Matching kinds" })).getAllByRole("option")).toHaveLength(1);
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("traefik.io/Middleware");
    await expect(canvas.queryByRole("combobox", { name: "Go to kind" })).toBeNull();
  },
};

/** The kind typed comes first, by its kubectl short name too, and the arrows move through the others. */
export const KindFinderKeys: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.keyboard(":");
    await userEvent.keyboard("se");
    const finder = canvas.getByRole("combobox", { name: "Go to kind" });
    const chosen = () => canvas.getByRole("option", { selected: true });
    await expect(canvas.getAllByRole("option").map((option) => option.textContent)).toEqual(["Secretscore", "Servicessvc", "DaemonSetsds", "Ingressesing", "StatefulSetssts"]);
    await expect(chosen()).toHaveTextContent("Secrets");
    await expect(finder).toHaveAttribute("aria-activedescendant", chosen().id);
    await userEvent.keyboard("{ArrowDown}");
    await expect(chosen()).toHaveTextContent("Services");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    await expect(chosen()).toHaveTextContent("StatefulSets");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect(args.onSelect).toHaveBeenLastCalledWith("/Service");

    await userEvent.keyboard(":cm{Enter}");
    await expect(args.onSelect).toHaveBeenLastCalledWith("/ConfigMap");
  },
};
