import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { ConnectError } from "./App";
import { displayName, type ClusterSettings } from "./clusters";
import { agedSince, Failure } from "./components/molecules/Failure/Failure";
import { ClusterOverview } from "./components/organisms/ClusterOverview/ClusterOverview";
import type { Answer, Probe } from "./metrics";
import { THROTTLING_PANEL, THROTTLING_WINDOW, throttled, type Concern, type ConcernView, type Overview as Data } from "./overview";
import type { Resource } from "./Palette";
import type { Status } from "./theme/status";

type Props = {
  context: string;
  settings?: ClusterSettings;
  onOpen: (resource: Resource, view: ConcernView) => void;
  /** Runs on Refresh too, such as to probe the other connected clusters again. */
  onRefresh?: () => void;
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

/** The overview of a connected cluster, read when it opens and on Refresh. */
export function Overview({ context, settings, onOpen, onRefresh, strip }: Props) {
  const cluster = displayName(context, settings);
  const [overview, setOverview] = useState<Data>();
  const [readAt, setReadAt] = useState(0);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const refresh = useCallback(() => setReads((reads) => reads + 1), []);

  useEffect(() => {
    let current = true;
    setRefreshing(true);
    const warnings = throttling(context, cluster, settings?.metrics).catch((reason: ConnectError) => `CPU throttling: ${reason.message}`);
    Promise.all([invoke<Data>("cluster_overview", { context }), warnings]).then(
      ([read, throttle]) => {
        if (!current) return;
        const extra = typeof throttle === "string" ? [] : throttle;
        setOverview({ ...read, concerns: [...read.concerns, ...extra].sort(worstFirst) });
        setReadAt(Date.now());
        setNotes([...read.failures, ...(typeof throttle === "string" ? [throttle] : [])]);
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
        refreshing={refreshing}
        onRefresh={() => {
          refresh();
          onRefresh?.();
        }}
        onOpen={(resource, view) => onOpen({ context, ...resource }, view)}
      />
    </>
  );
}
