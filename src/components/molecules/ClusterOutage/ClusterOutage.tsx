import type { Outage } from "../../../table";
import { Button } from "../../atoms/Button/Button";
import "./ClusterOutage.css";

type Props = {
  /** The cluster as Settings > Clusters names it. */
  cluster: string;
  outage: Outage;
  /** The current time in ms, so the countdown is stable in stories. */
  now: number;
  /** Whether rows from before the outage are on screen. */
  stale: boolean;
  onRetry: () => void;
  onSignIn: () => void;
  signingIn?: boolean;
  signInError?: string;
};

const time = (ms: number) => new Date(ms).toLocaleTimeString("en-GB");

/** Why a cluster's watch is down: the error as the cluster or the exec plugin gave it, and when the next try is. */
export function ClusterOutage({ cluster, outage, now, stale, onRetry, onSignIn, signingIn, signInError }: Props) {
  const login = outage.error.kind === "login";
  const wait = Math.ceil((outage.retryAt - now) / 1000);
  return (
    <div className={login ? "outage signin" : "outage"}>
      <p className="outage-title" role="alert">
        {login ? `Sign-in expired for ${cluster}` : `Cannot reach ${cluster}`}
      </p>
      <code>{outage.error.message}</code>
      <p>
        {wait > 0 ? `Next try in ${wait} s (try ${outage.attempt + 1}).` : `Trying again (try ${outage.attempt + 1}).`}
        {stale && ` You are seeing data from ${time(outage.since)}, read-only until the cluster is back.`}
        {login && " Other clusters keep working."}
      </p>
      <div className="outage-bar">
        {login && (
          <Button size="sm" variant="primary" loading={signingIn} onClick={onSignIn}>
            Sign in again
          </Button>
        )}
        <Button size="sm" onClick={onRetry}>
          Retry now
        </Button>
      </div>
      {signInError && <code role="alert">{signInError}</code>}
    </div>
  );
}
