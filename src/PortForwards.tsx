import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { Button } from "./components/atoms/Button/Button";
import { displayName, type AllClusterSettings, type SavedForward } from "./clusters";
import "./PortForwards.css";

/** A forward as src-tauri/src/forward.rs lists it; `failed` says why a saved one did not start on launch. */
export type RunningForward = SavedForward & { id: number; context: string; pod?: string | null; error?: string | null; failed?: string };

export const FORWARDS_VIEW = "forwards";

export const sameForward = (a: SavedForward, b: SavedForward) =>
  a.localPort === b.localPort && a.namespace === b.namespace && a.kind === b.kind && a.name === b.name && a.port === b.port;

type Props = {
  settings: AllClusterSettings;
  /** Stopping a forward stops restoring it on launch. */
  onStopped: (context: string, forward: SavedForward) => void;
};

/** The forwards of every cluster, which run until stopped or the app quits. */
export function PortForwards({ settings, onStopped }: Props) {
  const [forwards, setForwards] = useState<RunningForward[]>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(() => invoke<RunningForward[]>("list_forwards").then(setForwards, (reason) => setError(String(reason))), []);

  useEffect(() => {
    refresh();
    // shortcut: polled while the view is open, for the pod each forward goes through; push it on a Channel if it lags.
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  const stop = (forward: RunningForward) =>
    invoke("stop_forward", { id: forward.id }).then(() => {
      onStopped(forward.context, forward);
      refresh();
    });

  return (
    <section className="pfw" aria-label="Port forwards" data-region="list">
      {error && <p role="alert">{error}</p>}
      {forwards?.length === 0 ? (
        <p className="lead">No port forwards. Start one from the header of a pod or a service.</p>
      ) : (
        <table className="pfw-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Local address</th>
              <th>Target</th>
              <th>Namespace</th>
              <th>Cluster</th>
              <th>Through pod</th>
              <th>Restore on launch</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {forwards?.map((forward) => {
              const saved = settings[forward.context]?.forwards?.some((other) => sameForward(other, forward));
              return (
                <tr key={forward.id}>
                  <td className={forward.failed ? "pfw-fail" : forward.error ? "pfw-pend" : "pfw-ok"}>{forward.failed ? "Failed" : forward.error ? "Reconnecting" : "Active"}</td>
                  <td className="pfw-mono">127.0.0.1:{forward.localPort}</td>
                  <td className="pfw-mono">
                    {forward.kind === "Service" ? "svc" : "pod"}/{forward.name}:{forward.port}
                  </td>
                  <td>{forward.namespace}</td>
                  <td>{displayName(forward.context, settings[forward.context])}</td>
                  <td>{forward.failed ?? forward.error ?? forward.pod ?? "-"}</td>
                  <td>{saved ? "Yes" : "No"}</td>
                  <td>
                    <Button size="sm" onClick={() => stop(forward)}>
                      Stop
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
