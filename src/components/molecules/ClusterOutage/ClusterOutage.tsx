import { useState } from "react";
import type { Outage } from "../../../table";
import { Button } from "../../atoms/Button/Button";
import { agedSince, Failure } from "../Failure/Failure";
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
    <div className="outage">
      <Failure
        title={login ? `Sign-in expired for ${cluster}` : `Cannot reach ${cluster}`}
        error={outage.error.message}
        status={login ? "pend" : "fail"}
        lead={
          login &&
          signIn?.exec && (
            <p>
              Binnacle gets a token through your kubeconfig with <code>{signIn.exec}</code>. It answered:
            </p>
          )
        }
        note={
          <>
            {wait > 0 ? `Next try in ${wait} s (try ${outage.attempt + 1}).` : `Trying again (try ${outage.attempt + 1}).`}
            {stale && ` You are seeing data from ${agedSince(outage.since, now)}, read-only until the cluster is back.`}
            {login && " Other clusters keep working."}
            {login && signIn?.login && (
              <>
                {" "}
                Sign in again runs <code>{signIn.login}</code>.
              </>
            )}
          </>
        }
        primary={
          login && (
            <Button size="sm" variant="primary" loading={signingIn} onClick={onSignIn}>
              Sign in again
            </Button>
          )
        }
        onRetry={onRetry}
        retryLabel="Retry now"
      >
        {login && command && (
          <Button size="sm" onClick={() => copy(command)}>
            Copy command
          </Button>
        )}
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
      </Failure>
      {signInError && <code role="alert">{signInError}</code>}
    </div>
  );
}
