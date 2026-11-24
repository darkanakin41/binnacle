import { EnvTag } from "../../atoms/EnvTag/EnvTag";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { displayName, environmentOf, type AllClusterSettings } from "../../../clusters";
import type { HomeCluster, Reach } from "../ClusterCard/ClusterCard";
import "./ClusterStrip.css";

type Props = {
  /** The connected clusters, in tab order. */
  clusters: HomeCluster[];
  settings?: AllClusterSettings;
  reach: Record<string, Reach>;
  current: string;
  onSelect: (context: string) => void;
};

/** Every connected cluster at a glance, from its last probe and snapshot: health, nodes, pods and API latency. */
export function ClusterStrip({ clusters, settings, reach, current, onSelect }: Props) {
  return (
    <ul className="cstrip" aria-label="Connected clusters">
      {clusters.map(({ context, snapshot }) => {
        const one = reach[context];
        const probe = one?.state === "reachable" ? one.probe : snapshot;
        const health =
          one?.state === "signin" ? (
            <span title={one.message}>
              <StatusIcon status="unk" small /> Sign-in needed
            </span>
          ) : one?.state === "unreachable" ? (
            <span title={one.message}>
              <StatusIcon status="fail" small /> Unreachable
            </span>
          ) : snapshot && snapshot.unhealthy > 0 ? (
            <span>
              <StatusIcon status="fail" small /> {snapshot.unhealthy} unhealthy
            </span>
          ) : (
            <span>
              <StatusIcon status="ok" small /> Healthy
            </span>
          );
        return (
          <li key={context}>
            <button type="button" className="cstrip-card" aria-current={context === current || undefined} onClick={() => onSelect(context)}>
              <span className="cstrip-name">
                <EnvTag environment={environmentOf(context, settings?.[context])} /> <b>{displayName(context, settings?.[context])}</b>
                {probe && (
                  <span className="faint">
                    {probe.distribution} {probe.version}
                  </span>
                )}
              </span>
              <span className="cstrip-facts">
                {health}
                {probe && (
                  <span>
                    {probe.nodesReady}/{probe.nodes} nodes
                  </span>
                )}
                {snapshot && <span>{snapshot.pods} pods</span>}
                {one?.state === "reachable" && <span>API {one.probe.latencyMs} ms</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
