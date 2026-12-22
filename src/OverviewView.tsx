import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { readFiring, type Firing } from "./alerts";
import type { ConnectError } from "./App";
import { displayName, type ClusterSettings } from "./clusters";
import { agedSince, Failure } from "./components/molecules/Failure/Failure";
import { FiringAlerts } from "./components/organisms/ClusterOverview/FiringAlerts";
import { ClusterOverview } from "./components/organisms/ClusterOverview/ClusterOverview";
import type { Answer, HistorySource, Probe } from "./metrics";
import { THROTTLING_PANEL, THROTTLING_WINDOW, throttled, type Concern, type ConcernView, type Overview as Data } from "./overview";
import type { Resource } from "./Palette";
import type { Status } from "./theme/status";

type Props = {
  context: string;
  settings?: ClusterSettings;
  onOpen: (resource: Resource, view: ConcernView) => void;
  /** Runs on Refresh too, such as to probe the other connected clusters again. */
  onRefresh?: () => void;
  /** Shows the problems of every connected cluster; absent with only one. */
  onAllClusters?: () => void;
  /** Every connected cluster at a glance, above the overview. */
  strip?: ReactNode;
};

// From the least to the most severe, as crates/binnacle-kube/src/health.rs orders them.
const RANK: Status[] = ["ok", "limit", "unk", "pend", "term", "fail"];
const worstFirst = (a: Concern, b: Concern) => RANK.indexOf(b.status) - RANK.indexOf(a.status);

/** The pods the cluster's PromQL source sees throttled, or why it cannot tell. */
async function throttling(context: string, cluster: string, metrics: ClusterSettings["metrics"]): Promise<Concern[] | string> {
  const source = metrics?.history;
  if (!source) return `CPU throttling needs a PromQL source: connect one in Settings > Clusters > ${cluster} > Metrics.`;
  let query = metrics.queries?.[THROTTLING_PANEL];
  if (query === undefined) {
    const probes = await invoke<Probe[]>("probe_metrics_packs", { context, source });
    const found = (probes.find(({ id }) => id === metrics.pack) ?? probes[0])?.queries.find(({ panel }) => panel === THROTTLING_PANEL);
    if (!found || found.missing.length > 0) return "CPU throttling: the metrics source has no throttling metric.";
    query = found.promql;
  }
  const answer = await invoke<Answer>("test_metrics_query", { context, source, query, variables: { window: THROTTLING_WINDOW } });
  return throttled(answer);
}

/** `notes` says what the overview leaves out: the lists that failed, and the throttling without its metric. */
export type OverviewRead = { overview: Data; notes: string[] };

/** The overview of a connected cluster with the throttling its PromQL source sees, worst first. */
export async function readOverview(context: string, settings?: ClusterSettings): Promise<OverviewRead> {
  const warnings = throttling(context, displayName(context, settings), settings?.metrics).catch((reason: ConnectError) => `CPU throttling: ${reason.message}`);
  const [read, throttle] = await Promise.all([invoke<Data>("cluster_overview", { context }), warnings]);
  const [extra, note] = typeof throttle === "string" ? [[], [throttle]] : [throttle, []];
  return { overview: { ...read, concerns: [...read.concerns, ...extra].sort(worstFirst) }, notes: [...read.failures, ...note] };
}

/** The overview of a connected cluster, read when it opens and on Refresh. */
export function Overview({ context, settings, onOpen, onRefresh, onAllClusters, strip }: Props) {
  const cluster = displayName(context, settings);
  const [overview, setOverview] = useState<Data>();
  const [readAt, setReadAt] = useState(0);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const source = settings?.metrics?.history;
  const [alerts, setAlerts] = useState<{ source: HistorySource; at: number; firing?: Firing; error?: string }>();
  const refresh = useCallback(() => setReads((reads) => reads + 1), []);

  useEffect(() => {
    let current = true;
    setRefreshing(true);
    readOverview(context, settings).then(
      ({ overview, notes }) => {
        if (!current) return;
        setOverview(overview);
        setReadAt(Date.now());
        setNotes(notes);
        setError(undefined);
        setRefreshing(false);
      },
      (reason: ConnectError) => {
        if (!current) return;
        setError(reason.message);
        setRefreshing(false);
      },
    );
    return () => {
      current = false;
    };
  }, [context, cluster, settings?.metrics, reads]);

  // Apart from the overview, which a slow source must not hold back.
  useEffect(() => {
    let current = true;
    // A refresh keeps the alerts on screen, but not those of another source.
    setAlerts((shown) => (shown?.source === source ? shown : source && { source, at: 0 }));
    if (!source) return;
    readFiring(context, source).then(
      (firing) => current && setAlerts({ source, at: Date.now(), firing }),
      (reason: ConnectError) => current && setAlerts({ source, at: Date.now(), error: reason.message }),
    );
    return () => {
      current = false;
    };
  }, [context, source, reads]);

  if (!overview) {
    return error ? <Failure title={`Cannot check ${cluster}`} error={error} onRetry={refresh} /> : <p className="faint">Checking the cluster...</p>;
  }
  return (
    <>
      {error && <Failure title="The last refresh failed" error={error} note={`Showing the overview read at ${agedSince(readAt, Date.now())}.`} onRetry={refresh} />}
      <ClusterOverview
        cluster={cluster}
        strip={strip}
        overview={overview}
        notes={notes}
        alerts={alerts && <FiringAlerts {...alerts} />}
        refreshing={refreshing}
        onAllClusters={onAllClusters}
        onRefresh={() => {
          refresh();
          onRefresh?.();
        }}
        onOpen={(resource, view) => onOpen({ context, ...resource }, view)}
      />
    </>
  );
}
