import { useState } from "react";
import type { Outage } from "../../../table";
import { Button } from "../../atoms/Button/Button";
import { Kbd } from "../../atoms/Kbd/Kbd";
import "./ClusterOutage.css";

/** What signing in runs: the token command of the exec plugin, and the login command when the app knows it. */
export type SignIn = { exec: string | null; login: string | null };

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
  /** The commands of an expired sign-in, once read. */
  signIn?: SignIn;
  /** Opens the connection settings of the cluster. */
  onEditConnection: () => void;
  /** Shows the clusters, to work on another one. */
  onSwitchCluster: () => void;
};

const time = (ms: number) => new Date(ms).toLocaleTimeString("en-GB");

/** Why a cluster's watch is down: the error as the cluster or the exec plugin gave it, and when the next try is. */
export function ClusterOutage({ cluster, outage, now, stale, onRetry, onSignIn, signingIn, signInError, signIn, onEditConnection, onSwitchCluster }: Props) {
  const [copied, setCopied] = useState<string>();
  const login = outage.error.kind === "login";
  const wait = Math.ceil((outage.retryAt - now) / 1000);
  const command = signIn?.login ?? signIn?.exec;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("Command copied"),
      () => setCopied("Copy failed"),
    );
  return (
    <div className={login ? "outage signin" : "outage"}>
      <p className="outage-title" role="alert">
        {login ? `Sign-in expired for ${cluster}` : `Cannot reach ${cluster}`}
      </p>
      {login && signIn?.exec && (
        <p>
          Binnacle gets a token through your kubeconfig with <code>{signIn.exec}</code>. It answered:
        </p>
      )}
      <code>{outage.error.message}</code>
      <p>
        {wait > 0 ? `Next try in ${wait} s (try ${outage.attempt + 1}).` : `Trying again (try ${outage.attempt + 1}).`}
        {stale && ` You are seeing data from ${time(outage.since)}, read-only until the cluster is back.`}
        {login && " Other clusters keep working."}
      </p>
      {login && signIn?.login && (
        <p>
          Sign in again runs <code>{signIn.login}</code>.
        </p>
      )}
      <div className="outage-bar">
        {login && (
          <Button size="sm" variant="primary" loading={signingIn} onClick={onSignIn}>
            Sign in again
          </Button>
        )}
        {login && command && (
          <Button size="sm" onClick={() => copy(command)}>
            Copy command
          </Button>
        )}
        <Button size="sm" aria-keyshortcuts="r" onClick={onRetry}>
          Retry now <Kbd>r</Kbd>
        </Button>
        {!login && (
          <Button size="sm" onClick={onEditConnection}>
            Edit connection
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onSwitchCluster}>
          {login ? "Use another context" : "Switch cluster"}
        </Button>
        {copied && (
          <span className="faint" role="status">
            {copied}
          </span>
        )}
      </div>
      {signInError && <code role="alert">{signInError}</code>}
    </div>
  );
}
