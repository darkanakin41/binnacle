// The contract of the live metrics, see crates/binnacle-kube/src/metrics.rs.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";

/** Kubernetes quantities, such as `1520318n` and `41236Ki`. */
export type Usage = { cpu: string; memory: string };
/** As `resource_metrics` returns it; `usage` is null for a pod, whose use is the sum of its containers'. */
export type Metrics = { source: "metricsApi" | "kubelet"; usage: Usage | null; containers: (Usage & { name: string })[] };
/** CPU in cores, memory in bytes. */
export type Amount = { cpu: number; memory: number };

/** The metrics-server default resolution: asking more often reads the same sample again. */
export const INTERVAL_SECONDS = 15;
// shortcut: keeps the last hour of samples while the view stays open; history is the PromQL source's job (#46).
const KEPT = 240;

const FACTORS: Record<string, number> = {
  "": 1,
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
  Pi: 2 ** 50,
  Ei: 2 ** 60,
};

/** The number a Kubernetes quantity stands for, NaN for one it cannot read. */
export function quantity(value: string): number {
  const [, number, suffix] = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([a-zA-Z]*)$/.exec(value) ?? [];
  return number === undefined || !(suffix in FACTORS) ? NaN : Number(number) * FACTORS[suffix];
}

export const formatCpu = (cores: number) => (cores < 1 ? `${Math.round(cores * 1000)}m` : `${+cores.toFixed(2)}`);

export function formatMemory(bytes: number) {
  const [unit, size] = (["Gi", "Mi", "Ki"] as const).map((unit) => [unit, FACTORS[unit]] as const).find(([, size]) => bytes >= size) ?? ["", 1];
  return `${+(bytes / size).toFixed(1)}${unit}`;
}

export const amount = (usage: Usage): Amount => ({ cpu: quantity(usage.cpu), memory: quantity(usage.memory) });

/** The use of the node, or the sum of the pod's containers. */
export function total(metrics: Metrics): Amount {
  return metrics.usage
    ? amount(metrics.usage)
    : metrics.containers.map(amount).reduce((sum, next) => ({ cpu: sum.cpu + next.cpu, memory: sum.memory + next.memory }), { cpu: 0, memory: 0 });
}

type Resources = { limits?: Partial<Usage> };
type Spec = { containers?: { resources?: Resources }[] };

/** What the use compares to: a node's allocatable, or a pod's limits when every container sets one. */
export function bounds(object: KubeObject): Partial<Amount> {
  if (object.kind === "Node") {
    const allocatable = (object.status as { allocatable?: Partial<Usage> } | undefined)?.allocatable;
    const read = (value?: string) => (value ? quantity(value) : undefined);
    return { cpu: read(allocatable?.cpu), memory: read(allocatable?.memory) };
  }
  const containers = (object.spec as Spec | undefined)?.containers ?? [];
  const limit = (resource: keyof Usage) =>
    containers.length > 0 && containers.every(({ resources }) => resources?.limits?.[resource])
      ? containers.reduce((sum, { resources }) => sum + quantity(resources!.limits![resource]!), 0)
      : undefined;
  return { cpu: limit("cpu"), memory: limit("memory") };
}

export type Live = { samples: Amount[]; latest?: Metrics; error?: string };

/** Samples the use of a node or a pod every INTERVAL_SECONDS while mounted; `error` is why the last sample failed. */
export function useLiveMetrics(context: string, object: KubeObject): Live {
  const { kind, metadata, spec } = object;
  const namespace = metadata.namespace ?? "";
  const node = spec?.nodeName ?? "";
  const [live, setLive] = useState<Live>({ samples: [] });
  useEffect(() => {
    let current = true;
    setLive({ samples: [] });
    const read = () =>
      invoke<Metrics>("resource_metrics", { context, kind, namespace, name: metadata.name, node }).then(
        (latest) => current && setLive(({ samples }) => ({ samples: [...samples, total(latest)].slice(-KEPT), latest })),
        (reason: ConnectError) => current && setLive((live) => ({ ...live, error: reason.message })),
      );
    read();
    const timer = setInterval(read, INTERVAL_SECONDS * 1000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [context, kind, namespace, metadata.name, node]);
  return live;
}

/** The PromQL source of a cluster's history, see crates/binnacle-kube/src/promql.rs. A URL source's secret stays in the OS keychain. */
export type HistorySource =
  | { via: "service"; namespace: string; name: string; port: number; path: string }
  | { via: "url"; url: string; auth: "none" | "bearer" | "basic"; username?: string };
/** As `test_metrics_query` returns it: a row per series, or one without labels for a scalar. */
export type Answer = { series: number; rows: { labels: Record<string, string>; value: string }[] };
/** What a query runs for; a variable the query uses must be set. */
export type Variables = { namespace?: string; pod?: string; node?: string; hpa?: string; window?: string; step?: string };
/** As `probe_metrics_packs` returns it, the pack whose metric names the source has first; see crates/binnacle-kube/src/packs.rs. */
export type Probe = {
  id: string;
  name: string;
  found: number;
  total: number;
  queries: { panel: string; label: string; promql: string; missing: string[] }[];
};
/** As `detect_metrics` returns it; a candidate whose buildinfo answered has a version, else an error. */
export type Detection = {
  metricsApi: { service: string | null; available: boolean } | null;
  candidates: { product: string; source: HistorySource; version: string | null; error: string | null }[];
};
/** As `metrics_range` returns it: `[time, value]` points, time in Unix seconds. */
export type Series = { labels: Record<string, string>; points: [number, number][] };
/** In Unix seconds. */
export type Span = { start: number; end: number; step: number };
/** The last `last` seconds up to now, or a fixed span. */
export type TimeRange = { last: number } | { start: number; end: number };

export const PRESETS = [
  { label: "15m", last: 15 * 60 },
  { label: "1h", last: 3600 },
  { label: "6h", last: 6 * 3600 },
  { label: "24h", last: 24 * 3600 },
  { label: "7d", last: 7 * 24 * 3600 },
];

const STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
/** A point every this many pixels of chart width at most. */
const PIXELS_PER_POINT = 4;

/** The span of `range` with a step that gives a chart `width` pixels wide a point every few pixels. */
export function spanOf(range: TimeRange, width: number, now = Date.now() / 1000): Span {
  const [start, end] = "last" in range ? [now - range.last, now] : [range.start, range.end];
  const wanted = (end - start) / Math.max(width / PIXELS_PER_POINT, 1);
  return { start, end, step: STEPS.find((step) => step >= wanted) ?? STEPS[STEPS.length - 1] };
}

/** `seconds` as a PromQL duration, such as `5m`. */
export const duration = (seconds: number) => (seconds % 3600 === 0 ? `${seconds / 3600}h` : seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`);

/** A span of time for people, such as `40m`, `16h` or `4.7d`. */
export const formatDuration = (seconds: number) =>
  seconds >= 2 * 86400 ? `${+(seconds / 86400).toFixed(1)}d` : seconds >= 2 * 3600 ? `${+(seconds / 3600).toFixed(1)}h` : `${Math.max(1, Math.round(seconds / 60))}m`;

/** The `rate` range for a step: two steps, and at least the 2m that four 30 s scrapes need. */
export const windowOf = (step: number) => duration(Math.max(2 * step, 120));
