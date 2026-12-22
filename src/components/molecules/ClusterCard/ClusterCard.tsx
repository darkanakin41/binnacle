import { Button } from "../../atoms/Button/Button";
import { EnvTag } from "../../atoms/EnvTag/EnvTag";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { addProblems, type Problems, type Status } from "../../../theme/status";
import { DEFAULT_COLOUR, displayName, environmentOf, type ClusterSettings } from "../../../clusters";
import "./ClusterCard.css";

/** The live part of a snapshot, as `probe_cluster` returns it. */
export type Probe = { version: string; distribution: string; nodesReady: number; nodes: number; latencyMs: number };

/** What the app saw on the last visit, as `connect_cluster` returns it. Counts and versions only. */
export type Snapshot = Probe & {
  namespaces: number;
  pods: number;
  /** The unhealthy objects of the kinds the snapshot checks; `problems` holds the badge of each kind. */
  unhealthy: number;
  problems: Record<string, Problems>;
  metricsApi: boolean;
  argoCd: boolean;
  /** Milliseconds since the Unix epoch. */
  lastConnected: number;
};

/** What the last probe or connection said; absent before the first probe. */
export type Reach =
  | { state: "probing" }
  | { state: "reachable"; probe: Probe }
  | { state: "unreachable"; message: string }
  | { state: "signin"; message: string };

export type HomeCluster = {
  context: string;
  server: string | null;
  auth?: string | null;
  source: string | null;
  snapshot: Snapshot | null;
};

type Props = {
  cluster: HomeCluster;
  /** Settings > Clusters for the context: its name, colour and environment. */
  settings?: ClusterSettings;
  reach?: Reach;
  favourite: boolean;
  opening: boolean;
  /** The current time in ms, so the snapshot age is stable in stories. */
  now: number;
  onOpen: () => void;
  onRetry: () => void;
  onToggleFavourite: () => void;
};

/** How long ago `then` was, in the largest whole unit. */
export function ago(then: number, now: number) {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (60 * 24))} d ago`;
}

const STATE: Record<Reach["state"] | "never", { status: Status; label: string }> = {
  never: { status: "unk", label: "Never connected" },
  probing: { status: "pend", label: "Checking" },
  reachable: { status: "ok", label: "Reachable" },
  unreachable: { status: "fail", label: "Unreachable" },
  signin: { status: "unk", label: "Sign-in expired" },
};

export function ClusterCard({ cluster, settings, reach, favourite, opening, now, onOpen, onRetry, onToggleFavourite }: Props) {
  const { context, server, source, snapshot } = cluster;
  const state = snapshot || reach ? (reach?.state ?? "probing") : "never";
  const live = reach?.state === "reachable" ? reach.probe : undefined;
  const shown = live ?? snapshot;
  const name = displayName(context, settings);
  return (
    <li className={`hcard ${state}`}>
      <div className="hc-top">
        <span className="hc-dot" style={{ background: settings?.colour ?? DEFAULT_COLOUR }} aria-hidden="true" />
        <div className="hc-id">
          <h3>
            <span className="cluster-name">{name}</span>
            <EnvTag environment={environmentOf(context, settings)} />
          </h3>
          <div className="hc-ctx">{[name === context ? undefined : context, server, source, cluster.auth].filter(Boolean).join(" · ")}</div>
        </div>
        <button
          type="button"
          className="hc-pin"
          aria-pressed={favourite}
          aria-label={`Pin ${name}`}
          title={favourite ? "Unpin" : "Pin"}
          onClick={onToggleFavourite}
        >
          <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"
              fill={favourite ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      <p className="hc-state">
        <StatusIcon status={STATE[state].status} small />
        {STATE[state].label}
        {live && ` · ${live.latencyMs} ms`}
        {reach && "message" in reach && <span className="hc-why">{reach.message}</span>}
      </p>
      {snapshot && shown ? (
        <dl className="hc-snap">
          <dt>Version</dt>
          <dd>
            {shown.distribution} {shown.version}
          </dd>
          <dt>Nodes</dt>
          <dd>
            {shown.nodesReady} of {shown.nodes} ready
          </dd>
          <dt>Namespaces</dt>
          <dd>{snapshot.namespaces}</dd>
          <dt>Pods</dt>
          <dd>{snapshot.pods}</dd>
          <dt>Unhealthy</dt>
          <dd>
            <StatusIcon status={snapshot.unhealthy ? (addProblems(Object.values(snapshot.problems ?? {}))?.status ?? "fail") : "ok"} small />
            {snapshot.unhealthy || "None"}
          </dd>
          <dt>Metrics</dt>
          <dd>{snapshot.metricsApi ? "Metrics API" : "None found"}</dd>
          <dt>Argo CD</dt>
          <dd>{snapshot.argoCd ? "Found" : "Not found"}</dd>
        </dl>
      ) : (
        <p className="hc-empty">No snapshot yet. Binnacle saves one the first time you open this cluster.</p>
      )}
      <div className="hc-foot">
        <span className={state === "unreachable" ? "hc-old" : "faint"}>
          {snapshot ? `Snapshot as of ${ago(snapshot.lastConnected, now)}${live ? ", version and nodes live" : ""}` : ""}
        </span>
        {/* Opening starts with the check that just failed, so an unreachable cluster offers that check alone. */}
        <Button size="sm" variant={state === "signin" ? "primary" : "default"} loading={opening} onClick={state === "unreachable" ? onRetry : onOpen}>
          {state === "never" ? "Connect" : state === "signin" ? "Sign in again" : state === "unreachable" ? "Retry" : "Open"}
        </Button>
      </div>
    </li>
  );
}
