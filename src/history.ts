// The history panels of the Metrics tab: which pack queries each kind draws and what they compare to.
import type { Line, Reference } from "./components/molecules/TimeChart/TimeChart";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { denial } from "./access";
import { formatCpu, formatMemory, quantity, type HistorySource, type Probe, type Series, type Span } from "./metrics";

/** A fix a problem offers: a section of the cluster's settings to open, or an access request to copy. */
export type Fix = { label: string; settings: "metrics" | "packs" } | { label: string; copy: string };
/** Why a panel draws no chart, and how to fix it. */
export type Problem = { tone: "unk" | "fail" | "pend"; title: string; text: string; fixes?: Fix[] };
/** Runs one pack query over a span; rejects with a Problem. */
export type Run = (span: Span, signal: AbortSignal) => Promise<Series[]>;
/** The query of a pack panel, or why it cannot run. */
export type QueryOf = (panel: string) => Run | Problem;
export type Drawn = { lines: Line[]; kills?: number[] };
export type Panel = {
  id: string;
  title: string;
  format: (value: number) => string;
  references?: Reference[];
  wide?: boolean;
  load: ((span: Span, signal: AbortSignal) => Promise<Drawn>) | Problem;
};
/** The kubelet's hard eviction thresholds, such as `memory.available` to `100Mi`. */
export type Eviction = Record<string, string>;

const settingsPath = (cluster: string) => `Settings > Clusters > ${cluster} > Metrics`;

/** Without a PromQL source a pod or a node still has its live values, an HPA nothing. */
export const noSource = (cluster: string, live: boolean): Problem => ({
  tone: "unk",
  title: live ? "Connect a PromQL source for history" : "No history",
  text: `No PromQL source is set for ${cluster}, so there is no history${live ? ": the values above are sampled while this view is open" : ""}. Connect one in ${settingsPath(cluster)}.`,
});

const EDIT_QUERY: Fix = { label: "Edit query", settings: "packs" };

/** Why a query of `source` on `context` failed, from the error it gave. */
export function queryProblem(message: string, overridden: boolean, source: HistorySource, cluster: string, context: string): Problem {
  if (/is forbidden/.test(message) && source.via === "service") {
    const { request } = denial(context, { verb: "get", group: "", plural: "services", namespace: source.namespace, name: source.name, subresource: "proxy" });
    return {
      tone: "unk",
      title: "You cannot reach the source",
      text: `Your role cannot get services/proxy in ${source.namespace}, so Binnacle cannot query ${source.name} through the API server. Ask for that access, or set a direct URL source in ${settingsPath(cluster)}.`,
      fixes: [
        { label: "Copy access request", copy: request },
        { label: "Use a direct URL", settings: "metrics" },
      ],
    };
  }
  return {
    tone: "fail",
    title: "The query failed",
    text: `${message}${overridden ? ` The query is your override of the pack: edit or reset it in ${settingsPath(cluster)}.` : ""}`,
    fixes: [EDIT_QUERY],
  };
}

/** The query of each panel: the user's override, else the pack's when the source has its metric names. */
export function packQueries(pack: Probe, overrides: Record<string, string>, cluster: string, run: (promql: string, overridden: boolean) => Run): QueryOf {
  return (panel) => {
    const query = pack.queries.find((query) => query.panel === panel);
    const override = overrides[panel];
    if (override !== undefined) return run(override, true);
    if (!query) return { tone: "unk", title: "No query for this panel", text: `The ${pack.name} pack has no ${panel} query: that source has no such metric.` };
    if (query.missing.length > 0) {
      return {
        tone: "pend",
        title: "Metric not found",
        text: `${query.missing.join(", ")} ${query.missing.length > 1 ? "are" : "is"} not in this source: its exporter may be missing. Override the query in ${settingsPath(cluster)}.`,
        fixes: [EDIT_QUERY],
      };
    }
    return run(query.promql, false);
  };
}

const formatRate = (bytes: number) => `${formatMemory(bytes)}/s`;
const formatCount = (count: number) => `${Math.round(count)}`;
const formatPercent = (percent: number) => `${Math.round(percent)}%`;

/** Each series as a line named by the first of `keys` it has, else `fallback`. */
const named = (series: Series[], keys: string[], fallback: string): Line[] =>
  series.map(({ labels, points }) => ({ label: keys.map((key) => labels[key]).find(Boolean) ?? fallback, points }));

const isProblem = (query: Run | Problem): query is Problem => typeof query !== "function";

/** One line per series of the panel's query. */
function single(query: Run | Problem, keys: string[], fallback: string): Panel["load"] {
  return isProblem(query) ? query : (span, signal) => query(span, signal).then((series) => ({ lines: named(series, keys, fallback) }));
}

/** The in and out lines of a network panel. */
function traffic(queryOf: QueryOf, prefix: string): Panel["load"] {
  const [into, out] = [queryOf(`${prefix}-network-receive`), queryOf(`${prefix}-network-transmit`)];
  if (isProblem(into)) return into;
  if (isProblem(out)) return out;
  return (span, signal) =>
    Promise.all([into(span, signal), out(span, signal)]).then(([received, sent]) => ({ lines: [...named(received, [], "in"), ...named(sent, [], "out")] }));
}

type Resources = { requests?: Record<string, string>; limits?: Record<string, string> };
type PodSpec = { containers?: { name: string; resources?: Resources }[] };

/** The request and limit of each container that sets one, named by container when the pod has several. */
function containerReferences(object: KubeObject, resource: "cpu" | "memory"): Reference[] {
  const containers = (object.spec as PodSpec | undefined)?.containers ?? [];
  return containers.flatMap(({ name, resources }) =>
    (["limit", "request"] as const).flatMap((kind) => {
      const value = resources?.[kind === "limit" ? "limits" : "requests"]?.[resource];
      return value ? [{ kind, value: quantity(value), label: containers.length > 1 ? `${kind} ${name}` : undefined }] : [];
    }),
  );
}

/** The used memory at which the kubelet evicts: its capacity less the `memory.available` threshold. */
function memoryEviction(capacity: number, threshold?: string): Reference[] {
  if (!threshold || !capacity) return [];
  const value = threshold.endsWith("%") ? capacity * (1 - parseFloat(threshold) / 100) : capacity - quantity(threshold);
  return Number.isFinite(value) ? [{ kind: "eviction", value }] : [];
}

/** The times of the steps in which a container was OOM killed. */
const kills = (series: Series[]) => series.flatMap(({ points }) => points.filter(([, count]) => count >= 0.5).map(([time]) => time));

type Hpa = { minReplicas?: number; maxReplicas?: number; metrics?: { type: string; resource?: { name: string; target?: { averageUtilization?: number } } }[] };

/** The panels of a pod, a node or an HPA, from the queries of the source's pack. */
export function historyPanels(object: KubeObject, queryOf: QueryOf, eviction: Eviction = {}): Panel[] {
  if (object.kind === "Pod") {
    const memory = queryOf("pod-memory");
    const oom = queryOf("pod-oom-kills");
    return [
      {
        id: "memory",
        title: "Memory, per container",
        format: formatMemory,
        references: containerReferences(object, "memory"),
        wide: true,
        load: isProblem(memory)
          ? memory
          : (span, signal) =>
              Promise.all([memory(span, signal), isProblem(oom) ? [] : oom(span, signal).catch(() => [])]).then(([used, killed]) => ({
                lines: named(used, ["container", "container_name"], "memory"),
                kills: kills(killed),
              })),
      },
      { id: "cpu", title: "CPU, per container", format: formatCpu, references: containerReferences(object, "cpu"), load: single(queryOf("pod-cpu"), ["container", "container_name"], "cpu") },
      { id: "network", title: "Network", format: formatRate, load: traffic(queryOf, "pod") },
    ];
  }
  if (object.kind === "Node") {
    const status = object.status as { capacity?: Record<string, string>; allocatable?: Record<string, string> } | undefined;
    const allocatable = (resource: string): Reference[] => (status?.allocatable?.[resource] ? [{ kind: "allocatable", value: quantity(status.allocatable[resource]) }] : []);
    const nodefs = eviction["nodefs.available"];
    return [
      {
        id: "memory",
        title: "Memory used",
        format: formatMemory,
        references: [...allocatable("memory"), ...memoryEviction(quantity(status?.capacity?.memory ?? ""), eviction["memory.available"])],
        load: single(queryOf("node-memory"), [], "used"),
      },
      { id: "cpu", title: "CPU used", format: formatCpu, references: allocatable("cpu"), load: single(queryOf("node-cpu"), [], "used") },
      {
        id: "disk",
        title: "Disk free, fullest filesystem",
        format: formatMemory,
        // A share of the filesystem size needs that size, which the panel does not read.
        references: nodefs && !nodefs.endsWith("%") ? [{ kind: "eviction", value: quantity(nodefs), label: "eviction below" }] : [],
        load: single(queryOf("node-disk-available"), [], "free"),
      },
      { id: "network", title: "Network", format: formatRate, load: traffic(queryOf, "node") },
    ];
  }
  const spec = object.spec as Hpa | undefined;
  const targets = (spec?.metrics ?? []).flatMap(({ resource }) =>
    resource?.target?.averageUtilization ? [{ kind: "target" as const, value: resource.target.averageUtilization, label: `target ${resource.name}` }] : [],
  );
  return [
    {
      id: "replicas",
      title: "Replicas",
      format: formatCount,
      references: [
        ...(spec?.maxReplicas ? [{ kind: "max" as const, value: spec.maxReplicas }] : []),
        { kind: "min" as const, value: spec?.minReplicas ?? 1 },
      ],
      load: single(queryOf("hpa-replicas"), [], "replicas"),
    },
    { id: "utilization", title: "Utilization of requests", format: formatPercent, references: targets, load: single(queryOf("hpa-utilization"), ["metric_name"], "usage") },
  ];
}

/** The pods of a node, the heaviest memory first, with the memory and CPU of their last sample. */
export type TopPod = { namespace: string; pod: string; memory: number; cpu?: number };

export function topPods(queryOf: QueryOf): ((span: Span, signal: AbortSignal) => Promise<TopPod[]>) | Problem {
  const [memory, cpu] = [queryOf("node-pods-memory"), queryOf("node-pods-cpu")];
  if (isProblem(memory)) return memory;
  return (span, signal) =>
    Promise.all([memory(span, signal), isProblem(cpu) ? [] : cpu(span, signal).catch(() => [])]).then(([memories, cpus]) => {
      const last = ({ points }: Series) => points[points.length - 1]?.[1];
      const key = ({ labels }: Series) => `${labels.namespace}/${labels.pod}`;
      const cpuOf = new Map(cpus.map((series) => [key(series), last(series)]));
      return memories
        .map((series) => ({ namespace: series.labels.namespace, pod: series.labels.pod, memory: last(series) ?? 0, cpu: cpuOf.get(key(series)) }))
        .sort((a, b) => b.memory - a.memory);
    });
}
