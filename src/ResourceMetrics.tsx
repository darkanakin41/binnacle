import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { LiveMetrics } from "./components/organisms/LiveMetrics/LiveMetrics";
import { bounds, useLiveMetrics } from "./metrics";

/** The live use of a node or a pod, sampled while its Metrics tab is open. */
export function ResourceMetrics({ context, object }: { context: string; object: KubeObject }) {
  const live = useLiveMetrics(context, object);
  return <LiveMetrics {...live} bounds={bounds(object)} boundLabel={object.kind === "Node" ? "allocatable" : "limit"} />;
}
