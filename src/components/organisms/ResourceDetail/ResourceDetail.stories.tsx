import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { denial } from "../../../access";
import { Button } from "../../atoms/Button/Button";
import { MASK } from "../../../secrets";
import { ResourceDetail, type Detail } from "./ResourceDetail";

// Sample data, as `resource_detail` returns it. Links are never selected or disabled; the detail has loading and
// error states, and no hover of its own.
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const OK = { status: "ok", problem: false } as const;
const EXTRA = { health: OK, children: [], nextRun: null, argoApplication: null, upstream: [], certificate: null, routes: [], nodeCapacity: null, volumeUsage: null, provenance: { managedBy: null, deployedBy: null, lastWrittenBy: null } };

const POD: Detail = {
  object: {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: "open-webui-6c8d9b7f4-q7m2x",
      namespace: "apps",
      uid: "5f0c1d1e-8a4b-4c55-9d1f-2b7e3c9a0f11",
      creationTimestamp: ago(3 * 1440),
      labels: { app: "open-webui", "pod-template-hash": "6c8d9b7f4" },
      annotations: { "kubectl.kubernetes.io/restartedAt": "2026-11-18T09:12:00Z" },
      ownerReferences: [{ apiVersion: "apps/v1", kind: "ReplicaSet", name: "open-webui-6c8d9b7f4", controller: true }],
    },
    spec: {
      nodeName: "k3s-w-2",
      containers: [
        {
          name: "open-webui",
          image: "ghcr.io/open-webui/open-webui:v0.6.18",
          ports: [{ containerPort: 8080, protocol: "TCP", name: "http" }],
          resources: { requests: { cpu: "250m", memory: "512Mi" }, limits: { cpu: "1", memory: "1Gi" } },
        },
      ],
    },
    status: {
      phase: "Running",
      podIP: "10.42.2.118",
      conditions: [
        { type: "Ready", status: "False", reason: "ContainersNotReady", message: "containers with unready status: [open-webui]" },
        { type: "PodScheduled", status: "True" },
      ],
      containerStatuses: [
        {
          name: "open-webui",
          ready: false,
          restartCount: 14,
          state: { waiting: { reason: "CrashLoopBackOff", message: "back-off 5m0s restarting failed container=open-webui pod=open-webui-6c8d9b7f4-q7m2x" } },
          lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: ago(2) } },
        },
      ],
    },
  } as Detail["object"],
  ...EXTRA,
  health: { status: "fail", problem: true },
  provenance: {
    managedBy: { kind: "ReplicaSet", name: "open-webui-6c8d9b7f4", confidence: "high", source: "ownerReference" },
    deployedBy: { kind: "Argo CD", name: "open-webui", confidence: "med", source: "annotation argocd.argoproj.io/tracking-id" },
    lastWrittenBy: null,
  },
  events: [
    { type: "Warning", reason: "BackOff", message: "Back-off restarting failed container open-webui", count: 61, last: ago(2) },
    { type: "Normal", reason: "Pulled", message: "Image ghcr.io/open-webui/open-webui:v0.6.18 already present", count: 15, last: ago(2) },
  ],
};

/** A pod whose init container passed and whose app exits with an error, between two restarts. */
const CRASHING: Detail = {
  ...POD,
  object: {
    ...POD.object,
    metadata: { ...POD.object.metadata, name: "api-7d9f-x2k4" },
    spec: { nodeName: "k3s-w-1", initContainers: [{ name: "migrate", image: "ghcr.io/x/api:2.1" }], containers: [{ name: "api", image: "ghcr.io/x/api:2.1" }, { name: "proxy", image: "envoyproxy/envoy:v1.32" }] },
    status: {
      phase: "Running",
      initContainerStatuses: [{ name: "migrate", ready: true, restartCount: 0, state: { terminated: { reason: "Completed", exitCode: 0 } } }],
      containerStatuses: [
        { name: "api", ready: false, restartCount: 3, state: { terminated: { reason: "Error", exitCode: 1, message: "panic: missing DATABASE_URL" } } },
        { name: "proxy", ready: true, restartCount: 0, state: { running: {} } },
      ],
    },
  } as Detail["object"],
};

const DEPLOYMENT: Detail = {
  object: {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "forgejo", namespace: "apps", uid: "9a1b", generation: 4, creationTimestamp: ago(30 * 1440), labels: { app: "forgejo" } },
    spec: { replicas: 2, selector: { matchLabels: { app: "forgejo" } } },
    status: {
      observedGeneration: 4,
      replicas: 2,
      readyReplicas: 2,
      updatedReplicas: 2,
      availableReplicas: 2,
      conditions: [
        { type: "Available", status: "True", reason: "MinimumReplicasAvailable", message: "Deployment has minimum availability." },
        { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable" },
      ],
    },
  } as Detail["object"],
  ...EXTRA,
  children: [
    { namespace: "apps", name: "forgejo-5d8c7b-2xk9p", created: ago(3 * 1440), status: "Running", health: OK },
    { namespace: "apps", name: "forgejo-5d8c7b-h7q4m", created: ago(3 * 1440), status: "Running", health: OK },
  ],
  provenance: {
    managedBy: null,
    deployedBy: { kind: "Helm", name: "forgejo", confidence: "med", source: "annotation meta.helm.sh/release-name" },
    lastWrittenBy: { kind: "", name: "helm", confidence: "low", source: "managedFields" },
  },
  events: [],
};

const WIDGET: Detail = {
  object: {
    apiVersion: "e2e.binnacle.dev/v1",
    kind: "Widget",
    metadata: { name: "gear", namespace: "default", uid: "c0de", creationTimestamp: ago(5) },
  },
  ...EXTRA,
  events: null,
};

const HPA: Detail = {
  object: {
    apiVersion: "autoscaling/v2",
    kind: "HorizontalPodAutoscaler",
    metadata: { name: "authentik-server", namespace: "apps", uid: "a1", creationTimestamp: ago(41 * 1440) },
    spec: {
      scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "authentik-server" },
      minReplicas: 1,
      maxReplicas: 4,
      metrics: [
        { type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: 70 } } },
        { type: "Resource", resource: { name: "memory", target: { type: "Utilization", averageUtilization: 80 } } },
      ],
    },
    status: {
      currentReplicas: 4,
      desiredReplicas: 4,
      currentMetrics: [{ type: "Resource", resource: { name: "cpu", current: { averageUtilization: 82, averageValue: "410m" } } }],
      conditions: [
        { type: "AbleToScale", status: "True", reason: "ReadyForNewScale" },
        { type: "ScalingLimited", status: "True", reason: "TooManyReplicas", message: "the desired replica count is more than the maximum replica count" },
      ],
    },
  } as Detail["object"],
  ...EXTRA,
  health: { status: "limit", problem: false },
  events: [],
};

const NODE: Detail = {
  object: {
    apiVersion: "v1",
    kind: "Node",
    metadata: { name: "k3s-w-2", uid: "n2", creationTimestamp: ago(90 * 1440) },
    status: {
      capacity: { cpu: "8", memory: "32826584Ki", pods: "110" },
      allocatable: { cpu: "7800m", memory: "32724184Ki", pods: "110" },
      conditions: [
        { type: "MemoryPressure", status: "False", reason: "KubeletHasSufficientMemory" },
        { type: "Ready", status: "True", reason: "KubeletReady", message: "kubelet is posting ready status" },
      ],
    },
  } as Detail["object"],
  ...EXTRA,
  children: [
    { namespace: "apps", name: "open-webui-6c8d9b7f4-q7m2x", created: ago(3 * 1440), status: "CrashLoopBackOff", health: { status: "fail", problem: true } },
    { namespace: "kube-system", name: "coredns-7b98449c4-2xq9z", created: ago(9 * 1440), status: "Running", health: OK },
  ],
  nodeCapacity: {
    cpu: { used: 3.5, requested: 5.2, allocatable: 7.8 },
    memory: { used: 28.2 * 2 ** 30, requested: 20 * 2 ** 30, allocatable: 31.3 * 2 ** 30 },
    pods: { used: 19, requested: 19, allocatable: 110 },
  },
  events: [],
};

const JOB: Detail = {
  object: {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: "reindex-28911460",
      namespace: "apps",
      uid: "j1",
      creationTimestamp: ago(40),
      ownerReferences: [{ apiVersion: "batch/v1", kind: "CronJob", name: "reindex", controller: true }],
    },
    spec: { completions: 1, parallelism: 1, backoffLimit: 2 },
    status: {
      failed: 3,
      startTime: ago(40),
      conditions: [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded", message: "Job has reached the specified backoff limit" }],
    },
  } as Detail["object"],
  ...EXTRA,
  health: { status: "fail", problem: true },
  provenance: { managedBy: { kind: "CronJob", name: "reindex", confidence: "high", source: "ownerReference" }, deployedBy: null, lastWrittenBy: null },
  events: [],
};

const CRONJOB: Detail = {
  object: {
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: { name: "reindex", namespace: "apps", uid: "c1", creationTimestamp: ago(60 * 1440) },
    spec: { schedule: "*/20 * * * *", concurrencyPolicy: "Forbid" },
    status: { lastScheduleTime: ago(40), lastSuccessfulTime: ago(60) },
  } as Detail["object"],
  ...EXTRA,
  children: [
    { namespace: "apps", name: "reindex-28911460", created: ago(40), status: "Failed", health: { status: "fail", problem: true } },
    { namespace: "apps", name: "reindex-28911440", created: ago(60), status: "Complete", health: OK },
  ],
  nextRun: new Date(Date.now() + 5 * 60_000).toISOString(),
  events: [],
};

const meta = {
  title: "Organisms/ResourceDetail",
  component: ResourceDetail,
  args: { kind: "Pod", name: "open-webui-6c8d9b7f4-q7m2x", detail: POD, onOpen: fn() },
  decorators: [(Story) => <div style={{ width: 560, height: 640 }}>{Story()}</div>],
  // The YAML tab loads its editor lazily; a cold load under CI load outlasts findByRole, so load it before the story.
  loaders: [() => import("../YamlView/YamlView")],
} satisfies Meta<typeof ResourceDetail>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Pod: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("CrashLoopBackOff")).toBeVisible();
    await expect(canvas.getByText("k3s-w-2", { selector: ".dmeta span" })).toBeVisible();
    await expect(canvas.getByText("ContainersNotReady", { exact: false })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Node k3s-w-2" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "", kind: "Node", namespace: "", name: "k3s-w-2" });
    // The owner shows in the header and among the related objects; both open it.
    const owners = canvas.getAllByRole("button", { name: "ReplicaSet open-webui-6c8d9b7f4" });
    await expect(owners).toHaveLength(2);
    await userEvent.click(owners[0]);
    await expect(args.onOpen).toHaveBeenLastCalledWith({ group: "apps", kind: "ReplicaSet", namespace: "apps", name: "open-webui-6c8d9b7f4" });
  },
};

/** An OOMKilled container in a CrashLoopBackOff: the cause above everything, with its limit, restarts and next try. */
export const OomKilled: Story = {
  args: { logs: fn((start) => <p>The logs of {start ? `${start.container}, previous ${start.previous}` : "the pod"}</p>) },
  play: async ({ canvas, args }) => {
    const cause = canvas.getByRole("region", { name: "Failure cause" });
    await expect(cause).toHaveTextContent("Killed for using too much memory (OOMKilled, exit 137)");
    // The kubelet retries 5m after the exit 2m ago.
    await expect(cause).toHaveTextContent(/Container open-webui has a 1Gi memory limit\. It restarted 14 times; the next try is in [23]m\./);
    const container = canvas.getByLabelText("Container open-webui");
    await expect(container).toHaveTextContent("Waiting CrashLoopBackOff");
    await expect(container).toHaveTextContent("OOMKilled, exit 137, 2m ago");
    await expect(container).toHaveTextContent("cpu 250m / 1; memory 512Mi / 1Gi");
    await expect(container).toHaveTextContent("8080/TCP http");
    await userEvent.click(canvas.getByRole("button", { name: "Logs before the crash" }));
    await expect(canvas.getByRole("tab", { name: "Logs" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("tabpanel", { name: "Logs" })).toHaveTextContent("The logs of open-webui, previous true");
    await expect(args.logs).toHaveBeenLastCalledWith({ container: "open-webui", previous: true });
  },
};

/** A container that just exited with an error, next to a ready one, after an init container that completed. */
export const Crashing: Story = {
  args: { kind: "Pod", name: "api-7d9f-x2k4", detail: CRASHING, logs: () => <p>Logs</p> },
  play: async ({ canvas }) => {
    const cause = canvas.getByRole("region", { name: "Failure cause" });
    await expect(cause).toHaveTextContent("Exited with code 1 (Error)");
    await expect(cause).toHaveTextContent("Container api restarted 3 times. panic: missing DATABASE_URL");
    await expect(canvas.getByLabelText("Container migrate")).toHaveTextContent("migrate initTerminated Completed");
    await expect(canvas.getByLabelText("Container api")).toHaveTextContent("Terminated Error");
    await expect(canvas.getByLabelText("Container proxy")).toHaveTextContent("Running");
    await expect(canvas.getByRole("button", { name: "Logs before the crash" })).toBeVisible();
  },
};

/** Without a Logs tab, the cause offers no logs. */
export const OomKilledWithoutLogs: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Failure cause" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Logs before the crash" })).toBeNull();
  },
};

export const Deployment: Story = {
  args: { kind: "Deployment", name: "forgejo", detail: DEPLOYMENT },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("Available", { selector: ".pill" })).toBeVisible();
    await expect(canvas.getByRole("region", { name: "Replicas" })).toHaveTextContent("Desired2Ready2Updated2Available2");
    await expect(canvas.getByRole("region", { name: "Rollout" })).toHaveTextContent("Complete");
    await userEvent.click(canvas.getByRole("button", { name: "Pod forgejo-5d8c7b-2xk9p" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "", kind: "Pod", namespace: "apps", name: "forgejo-5d8c7b-2xk9p" });
    await expect(canvas.queryByRole("region", { name: "Related" })).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Events" }));
    await expect(canvas.getByText("No events.")).toBeVisible();
  },
};

/** A restart of its only pod: the header says what the list says, not the Available condition, which is False meanwhile. */
export const RollingOut: Story = {
  args: {
    kind: "Deployment",
    name: "forgejo",
    detail: {
      ...DEPLOYMENT,
      health: { status: "pend", problem: false, label: "Rolling out" },
      object: { ...DEPLOYMENT.object, status: { conditions: [{ type: "Available", status: "False", reason: "MinimumReplicasUnavailable" }] } } as Detail["object"],
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Rolling out", { selector: ".pill" })).toHaveClass("pend");
    await expect(canvas.queryByText("MinimumReplicasUnavailable", { selector: ".pill" })).toBeNull();
  },
};

/** A Deployment whose pods stay down: its rollout is not in progress. */
export const StaysDown: Story = {
  args: {
    kind: "Deployment",
    name: "forgejo",
    detail: {
      ...DEPLOYMENT,
      health: { status: "fail", problem: true, label: "Failing" },
      object: { ...DEPLOYMENT.object, status: { observedGeneration: 4, replicas: 2, updatedReplicas: 2 } } as Detail["object"],
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Failing", { selector: ".pill" })).toHaveClass("fail");
    await expect(canvas.getByRole("region", { name: "Rollout" })).toHaveTextContent("Stalled0 of 2 available.");
  },
};

/** An object on the path of a request: its relations chain in the Overview, whose Graph link shows the Relations tab. */
export const RelationsInOverview: Story = {
  args: {
    kind: "Pod",
    name: "open-webui-6c8d9b7f4-q7m2x",
    detail: POD,
    relations: (onGraph) =>
      onGraph ? (
        <section className="sect" aria-label="Relations">
          <h3>
            Relations
            <button type="button" className="more" onClick={onGraph}>
              Graph
            </button>
          </h3>
          <p>App open-webui, Deploy open-webui, Pod this</p>
        </section>
      ) : (
        <p>The relations graph</p>
      ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Relations" })).toHaveTextContent("App open-webui");
    await userEvent.click(canvas.getByRole("button", { name: "Graph" }));
    await expect(canvas.getByRole("tab", { name: "Relations" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("tabpanel", { name: "Relations" })).toHaveTextContent("The relations graph");
  },
};

/** A Deployment only its last field manager names: who manages it is a guess, and a rule can name it. */
export const ProvenanceGuess: Story = {
  args: {
    kind: "Deployment",
    name: "forgejo",
    detail: { ...DEPLOYMENT, provenance: { managedBy: null, deployedBy: null, lastWrittenBy: { kind: "", name: "kustomize-controller", confidence: "low", source: "managedFields" } } },
    onProvenanceRule: fn(),
  },
  play: async ({ canvas, args }) => {
    const guess = canvas.getByRole("region", { name: "Provenance guess" });
    await expect(guess).toHaveTextContent("Who manages this is a guess");
    await expect(guess).toHaveTextContent("The last field manager was kustomize-controller. Edits are not guarded.");
    await userEvent.click(canvas.getByRole("button", { name: "Add a provenance rule" }));
    await expect(args.onProvenanceRule).toHaveBeenCalled();
  },
};

/** A Deployment its Helm release names with medium confidence: no guess to point out. */
export const ProvenanceKnown: Story = {
  args: { kind: "Deployment", name: "forgejo", detail: DEPLOYMENT },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("region", { name: "Provenance guess" })).toBeNull();
  },
};

/** A rollout past its progress deadline: one new pod of three, which does not get ready. */
export const StuckRollout: Story = {
  args: {
    kind: "Deployment",
    name: "forgejo",
    detail: {
      ...DEPLOYMENT,
      health: { status: "fail", problem: true },
      object: {
        ...DEPLOYMENT.object,
        spec: { replicas: 3, selector: { matchLabels: { app: "forgejo" } } },
        status: {
          observedGeneration: 4,
          replicas: 4,
          readyReplicas: 3,
          updatedReplicas: 1,
          availableReplicas: 3,
          conditions: [
            { type: "Available", status: "True", reason: "MinimumReplicasAvailable" },
            { type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded", message: 'ReplicaSet "forgejo-7f9d" has timed out progressing.' },
          ],
        },
      } as Detail["object"],
      children: [
        { namespace: "apps", name: "forgejo-7f9d-q2w8e", created: ago(12), status: "CrashLoopBackOff", health: { status: "fail", problem: true } },
        ...DEPLOYMENT.children!,
      ],
    },
    logs: () => <p>The logs of the pods of deployment/forgejo</p>,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Replicas" })).toHaveTextContent("Desired3Ready3Updated1Available3");
    const rollout = canvas.getByRole("region", { name: "Rollout" });
    await expect(rollout).toHaveTextContent('StuckReplicaSet "forgejo-7f9d" has timed out progressing.');
    await expect(rollout.querySelector(".pill.fail")).not.toBeNull();
    await expect(canvas.getByRole("region", { name: "Pods" })).toHaveTextContent("CrashLoopBackOff");
    // A workload's Logs tab follows the pods its selector matches.
    await userEvent.click(canvas.getByRole("tab", { name: "Logs" }));
    await expect(canvas.getByRole("tabpanel", { name: "Logs" })).toHaveTextContent("The logs of the pods of deployment/forgejo");
  },
};

/** A custom resource: no status, no owner, and a user who may not list events. */
export const CustomResource: Story = {
  args: { kind: "Widget", name: "gear", detail: WIDGET },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("region", { name: "Conditions" })).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Events" }));
    await expect(canvas.getByText("You cannot list the events of this object.")).toBeVisible();
  },
};

export const Loading: Story = {
  args: { detail: undefined },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Reading Pod open-webui-6c8d9b7f4-q7m2x...");
    // A header inside a section has no banner role.
    await expect(canvasElement.querySelector(".dhead")).toHaveAttribute("aria-busy", "true");
  },
};

export const Failed: Story = {
  args: { detail: undefined, error: 'pods "open-webui-6c8d9b7f4-q7m2x" not found', onRetry: fn() },
  play: async ({ canvas, canvasElement, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("not found");
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(args.onRetry).toHaveBeenCalled();
    await expect(canvasElement.querySelector(".dhead")).not.toHaveAttribute("aria-busy");
  },
};

/** The body scrolls and takes the focus after the tabs, so the keyboard reaches a long object. */
export const Focus: Story = {
  args: { detail: DEPLOYMENT, kind: "Deployment", name: "forgejo" },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveFocus();
    await userEvent.tab();
    await expect(canvasElement.querySelector(".dbody")).toHaveFocus();
  },
};

/** The YAML tab shows the object the overview read, without a second read. */
export const Yaml: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "YAML" }));
    const yaml = await canvas.findByRole("textbox", { name: "YAML of Pod open-webui-6c8d9b7f4-q7m2x" });
    await expect(yaml).toHaveTextContent("phase: Running");
    await expect(canvas.queryByRole("region", { name: "Metadata" })).toBeNull();
  },
};

/** The Events tab lists the object's events from the same read, warnings marked, and counts them. */
export const Events: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Events 2" }));
    await expect(canvas.getByText("BackOff")).toBeVisible();
    await expect(canvas.getByRole("img", { name: "Warning" })).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Metadata" })).toBeNull();
  },
};

/** The Overview shows the three newest events, warnings first, and links to all of them. */
export const RecentEvents: Story = {
  args: {
    detail: {
      ...POD,
      events: [
        { type: "Normal", reason: "Pulled", message: "Image already present", count: 15, last: ago(1) },
        { type: "Normal", reason: "Created", message: "Created container open-webui", count: 15, last: ago(1) },
        { type: "Warning", reason: "BackOff", message: "Back-off restarting failed container open-webui", count: 61, last: ago(2) },
        { type: "Normal", reason: "Scheduled", message: "Successfully assigned apps/open-webui to k3s-w-2", count: 1, last: ago(3 * 1440) },
      ],
    },
  },
  play: async ({ canvas }) => {
    const recent = canvas.getByRole("region", { name: "Recent events" });
    const reasons = [...recent.querySelectorAll(".evline b")].map((reason) => reason.textContent);
    await expect(reasons).toEqual(["BackOff", "Pulled", "Created"]);
    await userEvent.click(canvas.getByRole("button", { name: "All 4 events" }));
    await expect(canvas.getByRole("tab", { name: "Events 4" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByText("Scheduled")).toBeVisible();
  },
};

/**
 * An HPA at its maximum: why it stops there, the replicas its metrics want, each metric against its target tick, and a
 * link to what it scales.
 */
export const HorizontalPodAutoscaler: Story = {
  args: { kind: "HorizontalPodAutoscaler", name: "authentik-server", detail: HPA },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("At limit", { selector: ".pill" })).toBeVisible();
    const cause = canvas.getByRole("region", { name: "Scaling cause" });
    await expect(cause).toHaveTextContent("Capped at 4 replicas, wants 5");
    await expect(cause).toHaveTextContent("cpu is at 82% against a 70% target.");
    const replicas = canvas.getByRole("region", { name: "Replicas" });
    await expect(replicas).toHaveTextContent("Minimum1Current4Desired45 before the capMaximum4");
    const metrics = canvas.getByRole("region", { name: "Metrics" });
    await expect(metrics).toHaveTextContent("82% / 70% target");
    await expect(metrics).toHaveTextContent("unknown / 80% target");
    await expect(canvas.getByRole("img", { name: "cpu: 82% of a 70% target" })).toBeVisible();
    await expect(canvas.getByText("TooManyReplicas", { exact: false })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Deployment authentik-server" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "apps", kind: "Deployment", namespace: "apps", name: "authentik-server" });
  },
};

/** A node: its use and requests against its allocatable, its conditions, and the pods it runs in a tab of their own. */
export const Node: Story = {
  args: { kind: "Node", name: "k3s-w-2", detail: NODE },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText("Ready", { selector: ".pill" })).toBeVisible();
    const capacity = canvas.getByRole("region", { name: "Used, requested, allocatable" });
    await expect(capacity).toHaveTextContent("CPU3.5 used · 5.2 requested · 7.8 cores");
    await expect(capacity).toHaveTextContent("Memory28.2Gi used · 20Gi requested · 31.3Gi");
    await expect(canvas.getByRole("img", { name: "Pods: used 19, requested 19, allocatable 110" })).toBeVisible();
    await expect(canvas.getByText("MemoryPressure")).toBeVisible();
    await userEvent.click(canvas.getByRole("tab", { name: "Pods" }));
    await expect(canvas.getByText("CrashLoopBackOff")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Pod coredns-7b98449c4-2xq9z" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "", kind: "Pod", namespace: "kube-system", name: "coredns-7b98449c4-2xq9z" });
  },
};

/** A node whose pods the user may not list: its capacity against its allocatable only. */
export const NodeWithoutPods: Story = {
  args: { kind: "Node", name: "k3s-w-2", detail: { ...NODE, children: null, nodeCapacity: null } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Capacity" })).toHaveTextContent("cpu7800m8memory32724184Ki32826584Ki");
  },
};

/** A job past its back-off limit: failed from the list's health, with its completions. */
export const Job: Story = {
  args: { kind: "Job", name: "reindex-28911460", detail: JOB },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Failed", { selector: ".pill" })).toBeVisible();
    const completions = canvas.getByRole("region", { name: "Completions" });
    await expect(completions).toHaveTextContent("Succeeded0 of 1");
    await expect(completions).toHaveTextContent("Failed3, back-off limit 2");
    await expect(completions).not.toHaveTextContent("Duration");
  },
};

const PVC: Detail = {
  object: {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "data-postgres-0", namespace: "apps", uid: "c1", creationTimestamp: ago(9 * 1440) },
    spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage: "10Gi" } } },
    status: { phase: "Bound", capacity: { storage: "10Gi" } },
  } as Detail["object"],
  ...EXTRA,
  volumeUsage: { used: 7.4 * 2 ** 30, capacity: 9.8 * 2 ** 30 },
  events: [],
};

/** A PersistentVolumeClaim a running pod mounts: the space used on it, from the kubelet. */
export const PersistentVolumeClaim: Story = {
  args: { kind: "PersistentVolumeClaim", name: "data-postgres-0", detail: PVC },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Disk: used 7.4Gi of 9.8Gi, 76%" })).toBeVisible();
  },
};

/** A PersistentVolumeClaim no running pod mounts: why its usage is missing. */
export const PersistentVolumeClaimUnmounted: Story = {
  args: { kind: "PersistentVolumeClaim", name: "data-postgres-0", detail: { ...PVC, volumeUsage: null } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Usage" })).toHaveTextContent("a running pod mounts the volume");
  },
};

/** A CronJob: its schedule with the next run, and the jobs it keeps, newest first. */
export const CronJob: Story = {
  args: { kind: "CronJob", name: "reindex", detail: CRONJOB },
  play: async ({ canvas, args }) => {
    const schedule = canvas.getByRole("region", { name: "Schedule" });
    await expect(schedule).toHaveTextContent("Schedule*/20 * * * *");
    await expect(schedule).toHaveTextContent(/Next runin [45]m/);
    await expect(schedule).toHaveTextContent("Last run40m ago");
    const jobs = canvas.getAllByRole("button", { name: /^Job reindex-/ });
    await expect(jobs.map((job) => job.textContent)).toEqual(["Job reindex-28911460", "Job reindex-28911440"]);
    await userEvent.click(jobs[1]);
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "batch", kind: "Job", namespace: "apps", name: "reindex-28911440" });
  },
};

/** The user may not list the jobs of a CronJob. */
export const CronJobDenied: Story = {
  args: { kind: "CronJob", name: "reindex", detail: { ...CRONJOB, children: null } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Jobs" })).toHaveTextContent("You cannot list them.");
  },
};

/** A pod's detail has a Logs tab; a workload's header offers the logs of its pods. */
export const Logs: Story = {
  args: { logs: () => <p>The logs of the pod</p>, actions: <button type="button">Logs</button> },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Logs" }));
    await expect(canvas.getByRole("tabpanel", { name: "Logs" })).toHaveTextContent("The logs of the pod");
    await expect(canvas.getByRole("button", { name: "Logs" })).toBeVisible();
  },
};

/** A pod's or a node's detail has a Metrics tab after its overview. */
export const Metrics: Story = {
  args: { metrics: <p>The live metrics of the pod</p> },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Overview", "Metrics", "YAML", "Events 2"]);
    await userEvent.click(canvas.getByRole("tab", { name: "Metrics" }));
    await expect(canvas.getByRole("tabpanel", { name: "Metrics" })).toHaveTextContent("The live metrics of the pod");
  },
};

const SECRET: Detail = {
  object: {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "authentik-db", namespace: "apps", uid: "5e", creationTimestamp: ago(41 * 1440) },
    ...{ type: "Opaque", data: { AUTHENTIK_POSTGRESQL__PASSWORD: MASK, AUTHENTIK_POSTGRESQL__USER: MASK } },
  },
  ...EXTRA,
  events: [],
};

/** A Secret: its keys masked; a reveal reads one value and hides it again, a copy leaves the value to Rust. */
export const Secret: Story = {
  args: {
    kind: "Secret",
    name: "authentik-db",
    detail: SECRET,
    secret: { reveal: fn(async () => "authentik"), copy: fn(async () => {}), denied: null },
  },
  play: async ({ canvas, args }) => {
    const data = canvas.getByRole("region", { name: "Data" });
    await expect(data).toHaveTextContent("TypeOpaque");
    await expect(data).not.toHaveTextContent("authentik");
    await userEvent.click(canvas.getByRole("button", { name: "Reveal AUTHENTIK_POSTGRESQL__USER" }));
    await expect(args.secret!.reveal).toHaveBeenCalledWith("AUTHENTIK_POSTGRESQL__USER");
    await waitFor(() => expect(data).toHaveTextContent("authentik"));
    await userEvent.click(canvas.getByRole("button", { name: "Hide AUTHENTIK_POSTGRESQL__USER" }));
    await expect(data).not.toHaveTextContent("authentik");
    await userEvent.click(canvas.getByRole("button", { name: "Copy AUTHENTIK_POSTGRESQL__PASSWORD" }));
    await expect(args.secret!.copy).toHaveBeenCalledWith("AUTHENTIK_POSTGRESQL__PASSWORD");
    await expect(await canvas.findByText(/The clipboard clears in 30 s/)).toBeVisible();
  },
};

/** A user who may list Secrets but not get one: Reveal and Copy show disabled, with why. */
export const SecretDenied: Story = {
  args: {
    kind: "Secret",
    name: "authentik-db",
    detail: SECRET,
    secret: {
      reveal: fn(),
      copy: fn(),
      denied: denial("homelab", { verb: "get", group: "", plural: "secrets", namespace: "apps", name: "authentik-db" }),
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Reveal AUTHENTIK_POSTGRESQL__USER" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Copy AUTHENTIK_POSTGRESQL__USER" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Copy AUTHENTIK_POSTGRESQL__USER" })).toHaveAccessibleDescription("Your user on homelab may not get secrets/authentik-db in apps.");
    await expect(canvas.getByText("Your role denies Reveal and Copy.")).toBeVisible();
  },
};

const STORE = {
  apiVersion: "external-secrets.io/v1",
  kind: "ClusterSecretStore",
  metadata: { name: "vault-backend", uid: "cs" },
  spec: { provider: { vault: { server: "https://vault.home.arpa", path: "secret" } } },
  status: { conditions: [{ type: "Ready", status: "True", reason: "Valid", message: "store validated" }] },
} as Detail["object"];

const EXTERNAL_SECRET: Detail = {
  object: {
    apiVersion: "external-secrets.io/v1",
    kind: "ExternalSecret",
    metadata: { name: "nextcloud-db", namespace: "apps", uid: "es" },
    spec: { refreshInterval: "1m", secretStoreRef: { kind: "ClusterSecretStore", name: "vault-backend" }, target: { name: "nextcloud-db" } },
    status: {
      refreshTime: ago(3 * 1440),
      conditions: [{ type: "Ready", status: "False", reason: "SecretSyncedError", message: "could not get secret data from provider" }],
    },
  } as Detail["object"],
  ...EXTRA,
  health: { status: "fail", problem: true },
  upstream: [STORE],
  events: [],
};

/** A failing ExternalSecret: the chain to its Secret and its store, and the error of its last sync. */
export const ExternalSecret: Story = {
  args: { kind: "ExternalSecret", name: "nextcloud-db", detail: EXTERNAL_SECRET },
  play: async ({ canvas, args }) => {
    const chain = canvas.getByRole("region", { name: "Where it comes from" });
    await expect(chain).toHaveTextContent("Secret nextcloud-db");
    await expect(chain).toHaveTextContent("Provider vault https://vault.home.arpa");
    const sync = canvas.getByRole("region", { name: "Sync" });
    await expect(sync).toHaveTextContent("ReadyFalse, SecretSyncedError");
    await expect(sync).toHaveTextContent("Last errorcould not get secret data from provider");
    await expect(sync).toHaveTextContent("Last sync3d ago");
    await expect(sync).toHaveTextContent("Refresh every1m");
    await userEvent.click(canvas.getByRole("button", { name: "ClusterSecretStore vault-backend" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "external-secrets.io", kind: "ClusterSecretStore", namespace: "apps", name: "vault-backend" });
  },
};

/** A Secret that an ExternalSecret writes explains where it comes from, and the store's own error. */
export const SecretFromExternalSecret: Story = {
  args: {
    kind: "Secret",
    name: "nextcloud-db",
    detail: {
      ...SECRET,
      upstream: [
        EXTERNAL_SECRET.object,
        { ...STORE, status: { conditions: [{ type: "Ready", status: "False", reason: "InvalidProviderConfig", message: "unable to validate store" }] } },
      ],
    },
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("region", { name: "Sync" })).toHaveTextContent("StoreFalse InvalidProviderConfig: unable to validate store");
    await userEvent.click(canvas.getByRole("button", { name: "ExternalSecret nextcloud-db" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "external-secrets.io", kind: "ExternalSecret", namespace: "apps", name: "nextcloud-db" });
  },
};

/** A store: its provider, and the ExternalSecrets that read from it, each opening its detail. */
export const SecretStore: Story = {
  args: {
    kind: "ClusterSecretStore",
    name: "vault-backend",
    detail: {
      object: STORE,
      ...EXTRA,
      children: [{ namespace: "apps", name: "nextcloud-db", created: ago(88 * 1440), status: "SecretSyncedError", health: { status: "fail", problem: true } }],
      events: [],
    },
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("region", { name: "Provider" })).toHaveTextContent("Providervault https://vault.home.arpa");
    await userEvent.click(canvas.getByRole("button", { name: "ExternalSecret nextcloud-db" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "external-secrets.io", kind: "ExternalSecret", namespace: "apps", name: "nextcloud-db" });
  },
};

const days = (count: number) => new Date(Date.now() + count * 86_400_000).toISOString();

const CERTIFICATE: Detail["object"] = {
  apiVersion: "cert-manager.io/v1",
  kind: "Certificate",
  metadata: { name: "open-webui-tls", namespace: "apps", uid: "c9", creationTimestamp: ago(23 * 1440) },
  spec: { secretName: "open-webui-tls", dnsNames: ["chat.home.arpa"], issuerRef: { name: "letsencrypt-prod", kind: "ClusterIssuer" } },
  status: {
    conditions: [{ type: "Ready", status: "True", reason: "Ready", message: "Certificate is up to date and has not expired" }],
    notBefore: days(-23),
    notAfter: days(67),
    renewalTime: days(37),
    revision: 4,
  },
} as Detail["object"];

/** A Certificate: where its Secret comes from, when it expires and renews, and its requests. */
export const Certificate: Story = {
  args: {
    kind: "Certificate",
    name: "open-webui-tls",
    detail: {
      object: CERTIFICATE,
      ...EXTRA,
      children: [{ namespace: "apps", name: "open-webui-tls-4", created: ago(23 * 1440), status: "", health: OK }],
      events: [],
    },
  },
  play: async ({ canvas, args }) => {
    const validity = canvas.getByRole("region", { name: "Validity" });
    await expect(validity).toHaveTextContent(/Expires6[67] days/);
    await expect(validity).toHaveTextContent(/Renewsin 3[67] days.*, 30 days before expiry/);
    await expect(validity).toHaveTextContent(/Revision4last issued 2[23]d ago/);
    await expect(canvas.getByRole("img", { name: /^Certificate lifetime: 2[234] of 90 days used, renewal at day 60$/ })).toBeVisible();
    await expect(validity).toHaveTextContent(/renewal ▾ day 60expiry day 90/);
    await userEvent.click(canvas.getByRole("button", { name: "ClusterIssuer letsencrypt-prod" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "cert-manager.io", kind: "ClusterIssuer", namespace: "", name: "letsencrypt-prod" });
    await userEvent.click(canvas.getByRole("button", { name: "Secret open-webui-tls" }));
    await expect(args.onOpen).toHaveBeenLastCalledWith({ group: "", kind: "Secret", namespace: "apps", name: "open-webui-tls" });
    await expect(canvas.getByRole("button", { name: "CertificateRequest open-webui-tls-4" })).toBeVisible();
  },
};

/** A Ready Certificate late to renew: the header shows the list's failure, not the Ready condition. */
export const CertificateLate: Story = {
  args: {
    kind: "Certificate",
    name: "open-webui-tls",
    detail: { object: CERTIFICATE, ...EXTRA, health: { status: "fail", problem: true }, events: [] },
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector(".dhead .pill.fail")).not.toBeNull();
  },
};

/** A TLS Secret that a Certificate issues: the chain links back, and the expiry comes from the Certificate. */
export const TlsSecret: Story = {
  args: {
    kind: "Secret",
    name: "open-webui-tls",
    detail: {
      object: {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "open-webui-tls", namespace: "apps", uid: "s9", annotations: { "cert-manager.io/certificate-name": "open-webui-tls" } },
        ...{ type: "kubernetes.io/tls", data: { "tls.crt": MASK, "tls.key": MASK } },
      },
      ...EXTRA,
      certificate: CERTIFICATE,
      events: [],
    },
    secret: { reveal: fn(), copy: fn(), denied: null },
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("region", { name: "Validity" })).toHaveTextContent(/Expires6[67] days/);
    await userEvent.click(canvas.getByRole("button", { name: "Certificate open-webui-tls" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "cert-manager.io", kind: "Certificate", namespace: "apps", name: "open-webui-tls" });
    await expect(args.secret!.reveal).not.toHaveBeenCalled();
  },
};

/** An Argo CD Application out of sync: what it manages, with health and sync, and the resources out of sync. */
export const Application: Story = {
  args: {
    kind: "Application",
    name: "open-webui",
    detail: {
      object: {
        apiVersion: "argoproj.io/v1alpha1",
        kind: "Application",
        metadata: { name: "open-webui", namespace: "argocd", uid: "a1", creationTimestamp: ago(90 * 1440) },
        status: {
          sync: { status: "OutOfSync" },
          health: { status: "Degraded" },
          resources: [
            { group: "apps", kind: "Deployment", namespace: "apps", name: "open-webui", status: "Synced", health: { status: "Degraded", message: "0 of 1 pods ready" } },
            { kind: "Service", namespace: "apps", name: "open-webui", status: "Synced", health: { status: "Healthy" } },
            { kind: "ConfigMap", namespace: "apps", name: "open-webui-env", status: "OutOfSync" },
          ],
        },
      } as Detail["object"],
      ...EXTRA,
      health: { status: "fail", problem: true },
      events: [],
    },
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("region", { name: "Sync" })).toHaveTextContent("SyncOutOfSync");
    await expect(canvas.getByRole("region", { name: "Sync" })).toHaveTextContent("Argo CD projects and roles do not");
    const tree = canvas.getByRole("region", { name: "Resources" });
    await expect(tree).toHaveTextContent("Deployment open-webuiDegradedSynced");
    await userEvent.click(canvas.getByRole("button", { name: "Deployment open-webui" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "apps", kind: "Deployment", namespace: "apps", name: "open-webui" });
    const outOfSync = canvas.getByRole("region", { name: "Out of sync" });
    await expect(outOfSync).toHaveTextContent("ConfigMap open-webui-env");
    await expect(outOfSync).not.toHaveTextContent("Deployment");
    await expect(canvas.getByRole("region", { name: "Diff, history and rollback" })).toHaveTextContent("once the Argo CD API is set in Settings > Clusters");
  },
};

/**
 * A Traefik IngressRoute: per route, its rule with the hosts and paths read from it, its middlewares and backend
 * services as links; a rule the parser does not read shows raw only. Then its TLS and entry points.
 */
export const IngressRoute: Story = {
  args: {
    kind: "IngressRoute",
    name: "open-webui",
    detail: {
      object: {
        apiVersion: "traefik.io/v1alpha1",
        kind: "IngressRoute",
        metadata: { name: "open-webui", namespace: "apps", uid: "r1", creationTimestamp: ago(40 * 1440) },
        spec: {
          entryPoints: ["websecure"],
          routes: [
            {
              match: "Host(`chat.home.arpa`) && PathPrefix(`/api`)",
              middlewares: [{ name: "strip-api" }, { name: "auth", namespace: "traefik" }],
              services: [{ name: "open-webui", port: 8080 }],
            },
            { match: "Host(`chat.home.arpa`) && Header(`X-Debug`, `1`)", services: [{ name: "api@internal", kind: "TraefikService" }] },
          ],
          tls: { secretName: "open-webui-tls" },
        },
      } as Detail["object"],
      ...EXTRA,
      routes: [{ hosts: ["chat.home.arpa"], paths: ["/api*"] }, null],
      events: [],
    },
  },
  play: async ({ canvas, args }) => {
    const routes = canvas.getByRole("region", { name: "Routes" });
    await expect(routes).toHaveTextContent("Hostschat.home.arpa");
    await expect(routes).toHaveTextContent("Paths/api*");
    await expect(routes).toHaveTextContent("RuleHost(`chat.home.arpa`) && Header(`X-Debug`, `1`)");
    await expect(routes).toHaveTextContent("TraefikService api@internal");
    await expect(canvas.queryByRole("button", { name: "TraefikService api@internal" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Service open-webui :8080" }));
    await expect(args.onOpen).toHaveBeenCalledWith({ group: "", kind: "Service", namespace: "apps", name: "open-webui" });
    await userEvent.click(canvas.getByRole("button", { name: "Middleware auth" }));
    await expect(args.onOpen).toHaveBeenLastCalledWith({ group: "traefik.io", kind: "Middleware", namespace: "traefik", name: "auth" });
    await userEvent.click(canvas.getByRole("button", { name: "Secret open-webui-tls" }));
    await expect(args.onOpen).toHaveBeenLastCalledWith({ group: "", kind: "Secret", namespace: "apps", name: "open-webui-tls" });
    await expect(canvas.getByRole("region", { name: "Entry points" })).toHaveTextContent("websecure");
  },
};

const onDelete = fn();

/** The header actions run with their keys while the focus is in the detail, but not while typing in the YAML editor. */
export const HeaderKeys: Story = {
  args: {
    logs: () => <p>The logs of the pod</p>,
    edit: { schema: () => Promise.resolve({}), save: fn(() => Promise.resolve()), reload: fn() },
    actions: (views) => (
      <>
        <Button size="sm" aria-keyshortcuts="l" onClick={views.logs}>
          Logs
        </Button>
        <Button size="sm" aria-keyshortcuts="e" onClick={views.editYaml}>
          Edit YAML
        </Button>
        {/* Denied: its key does nothing. */}
        <Button size="sm" variant="danger" aria-keyshortcuts="Control+D" disabled onClick={onDelete}>
          Delete
        </Button>
      </>
    ),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Logs" })).toHaveAttribute("aria-keyshortcuts", "l");
    await userEvent.click(canvas.getByRole("tab", { name: "Overview" }));
    await userEvent.keyboard("l");
    await expect(canvas.getByRole("tabpanel", { name: "Logs" })).toHaveTextContent("The logs of the pod");
    await userEvent.keyboard("{Control>}d{/Control}");
    await expect(onDelete).not.toHaveBeenCalled();

    await userEvent.keyboard("e");
    const editor = await canvas.findByRole("textbox", { name: "YAML of Pod open-webui-6c8d9b7f4-q7m2x" });
    await expect(editor).not.toHaveAttribute("aria-readonly");
    await userEvent.click(editor);
    await userEvent.keyboard("l");
    await expect(editor).toHaveTextContent(/l/);
    // The edit shows alone, so no action of the header runs on the object meanwhile.
    await expect(canvas.queryByRole("button", { name: "Logs" })).toBeNull();
    await expect(canvas.queryByRole("tab")).toBeNull();
    // Esc goes back to the read-only view, as the YAML edit stories end, once the typed change is discarded.
    await userEvent.keyboard("{Escape}");
    await userEvent.click(await canvas.findByRole("button", { name: "Discard" }));
    await expect(await canvas.findByRole("button", { name: "Edit" })).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "YAML" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByRole("button", { name: "Edit YAML" })).toHaveFocus();
  },
};
