import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ReactNode } from "react";
import type { ConnectError } from "./App";
import { displayName, type ClusterSettings } from "./clusters";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import type { Rollout } from "./components/molecules/TimeChart/TimeChart";
import { Button } from "./components/atoms/Button/Button";
import { LiveMetrics } from "./components/organisms/LiveMetrics/LiveMetrics";
import { MetricsHistory, Pressure, ProblemCard } from "./components/organisms/MetricsHistory/MetricsHistory";
import { historyPanels, noSource, packQueries, queryProblem, topPods, type Eviction, type Fix, type Problem, type QueryOf, type Run } from "./history";
import { bounds, duration, useLiveMetrics, windowOf, type HistorySource, type Probe, type Series } from "./metrics";

/** Opens a section of the cluster's metrics settings. */
type OnSettings = (section: Extract<Fix, { settings: unknown }>["settings"]) => void;
type Props = { context: string; object: KubeObject; settings?: ClusterSettings; onSettings: OnSettings };
type Metrics = NonNullable<ClusterSettings["metrics"]>;

/** The Metrics tab of a node, a pod or an HPA: the history from the cluster's PromQL source, else the live use then a way to set up one. */
export function ResourceMetrics({ context, object, settings, onSettings }: Props) {
  const cluster = displayName(context, settings);
  const metrics = settings?.metrics;
  const live = object.kind !== "HorizontalPodAutoscaler" && <Live context={context} object={object} onSetUp={() => onSettings("metrics")} />;
  if (!metrics?.history) {
    return (
      <div className="dbody" tabIndex={0}>
        {live}
        <ProblemCard
          title="History"
          problem={noSource(cluster, !!live)}
          action={
            <Button size="sm" onClick={() => onSettings("metrics")}>
              Set up metrics for {cluster}
            </Button>
          }
        />
      </div>
    );
  }
  // Remounted when the settings change, so the panels run the new source, pack or overrides.
  return <History key={JSON.stringify(metrics)} context={context} cluster={cluster} object={object} metrics={{ ...metrics, history: metrics.history }} live={live || undefined} onSettings={onSettings} />;
}

function Live({ context, object, onSetUp }: { context: string; object: KubeObject; onSetUp: () => void }) {
  const live = useLiveMetrics(context, object);
  const restarts = object.status?.containerStatuses && Object.fromEntries(object.status.containerStatuses.map(({ name, restartCount = 0 }) => [name, restartCount]));
  return <LiveMetrics {...live} bounds={bounds(object)} boundLabel={object.kind === "Node" ? "allocatable" : "limit"} restarts={restarts} onSetUp={onSetUp} />;
}

/** The workload whose rollouts change what the charts of `object` show: the controller of a pod, the target of an HPA. */
const workloadOf = ({ kind, metadata, spec }: KubeObject): { kind: string; name: string } | undefined =>
  kind === "Pod" ? metadata.ownerReferences?.find(({ controller }) => controller) : kind === "HorizontalPodAutoscaler" ? spec?.scaleTargetRef : undefined;

let nextQuery = 0;

type HistoryProps = { context: string; cluster: string; object: KubeObject; metrics: Metrics & { history: HistorySource }; live?: ReactNode; onSettings: OnSettings };

function History({ context, cluster, object, metrics, live, onSettings }: HistoryProps) {
  const source = metrics.history;
  const { kind, metadata } = object;
  const [pack, setPack] = useState<Probe | Problem>();
  const [eviction, setEviction] = useState<Eviction>({});
  const node = kind === "Node" ? metadata.name : undefined;

  useEffect(() => {
    let current = true;
    invoke<Probe[]>("probe_metrics_packs", { context, source }).then(
      (probes) => current && setPack(probes.find(({ id }) => id === metrics.pack) ?? probes[0]),
      (reason: ConnectError) => current && setPack(queryProblem(reason.message, false, source, cluster, context)),
    );
    return () => {
      current = false;
    };
  }, [context]);

  useEffect(() => {
    // Without nodes/proxy the charts only lack their eviction lines.
    if (node) invoke<Eviction>("kubelet_eviction", { context, node }).then(setEviction, () => {});
  }, [context, node]);

  if (!pack) {
    return (
      <div className="dbody" tabIndex={0}>
        <p className="faint">Checking the metric names of the source...</p>
      </div>
    );
  }

  const variables = {
    namespace: metadata.namespace,
    pod: kind === "Pod" ? metadata.name : undefined,
    node,
    hpa: kind === "HorizontalPodAutoscaler" ? metadata.name : undefined,
  };
  const workload = workloadOf(object);
  const run = (promql: string, overridden: boolean): Run => (span, signal) => {
    const id = nextQuery++;
    signal.addEventListener("abort", () => invoke("cancel_metrics_range", { id }));
    return invoke<Series[]>("metrics_range", {
      id,
      context,
      source,
      query: promql,
      variables: { ...variables, step: duration(span.step), window: windowOf(span.step) },
      span,
    }).catch((reason: ConnectError) => Promise.reject(queryProblem(reason.message, overridden, source, cluster, context)));
  };
  const queryOf: QueryOf = "queries" in pack ? packQueries(pack, metrics.queries ?? {}, cluster, run) : () => pack;

  return (
    <MetricsHistory
      panels={historyPanels(object, queryOf, eviction)}
      source={`${"name" in pack ? pack.name : "PromQL"} at ${source.via === "service" ? `${source.namespace}/${source.name}` : source.url}`}
      live={live}
      pods={kind === "Node" ? topPods(queryOf) : undefined}
      rollouts={workload && (() => invoke<Rollout[]>("workload_rollouts", { context, kind: workload.kind, namespace: metadata.namespace, name: workload.name }))}
      onSettings={onSettings}
    >
      {kind === "Node" && <Pressure conditions={object.status?.conditions} />}
    </MetricsHistory>
  );
}
