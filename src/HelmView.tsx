import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import { useDenial } from "./access";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { Input } from "./components/atoms/Input/Input";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { HelmReleases, type Release, type Revision } from "./components/organisms/HelmReleases/HelmReleases";
import { confirmation } from "./safety";

/** The sidebar entry of the Helm releases, a view rather than a kind. */
export const HELM_VIEW = "kind:/HelmRelease";

type Running = { busy?: boolean; error?: string } & ({ action: "rollback"; revision: number } | { action: "upgrade"; chart: string; version: string; values: string });

/** The Helm releases of a connected cluster through its helm binary, read when the view opens and on Refresh. */
export function HelmView({ context, settings }: { context: string; settings?: ClusterSettings }) {
  const cluster = displayName(context, settings);
  const environment = environmentOf(context, settings);
  const [releases, setReleases] = useState<Release[]>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<{ namespace: string; name: string }>();
  const [values, setValues] = useState<string>();
  const [history, setHistory] = useState<Revision[]>();
  const [detailError, setDetailError] = useState<string>();
  const [running, setRunning] = useState<Running>();
  const [done, setDone] = useState<string>();
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let current = true;
    invoke<Release[]>("helm_releases", { context }).then(
      (listed) => {
        if (!current) return;
        setReleases(listed);
        setError(undefined);
      },
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, reads]);

  useEffect(() => {
    if (!selected) return;
    let current = true;
    const target = { context, ...selected };
    setDetailError(undefined);
    Promise.all([invoke<string>("helm_values", target), invoke<Revision[]>("helm_history", target)]).then(
      ([read, revisions]) => {
        if (!current) return;
        setValues(read);
        setHistory(revisions);
      },
      (reason: ConnectError) => current && setDetailError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, selected, reads]);

  const release = releases?.find((one) => one.namespace === selected?.namespace && one.name === selected?.name);
  const check = confirmation("helm", "object", environment, settings?.safety);
  // Helm records each revision in a Secret of the release namespace; the API server checks the rest as helm goes.
  const denied = useDenial(check.allowed && release ? "create" : undefined, { context, group: "", kind: "Secret", namespace: release?.namespace ?? "", name: "" });

  const select = (next: Release) => {
    setSelected({ namespace: next.namespace, name: next.name });
    setValues(undefined);
    setHistory(undefined);
    setDone(undefined);
  };

  const confirm = () => {
    if (!running || !release) return;
    const target = { context, namespace: release.namespace, name: release.name };
    if (running.action === "upgrade" && !running.chart.trim()) return setRunning({ ...running, error: "Enter the chart to upgrade to." });
    setRunning({ ...running, busy: true, error: undefined });
    const call =
      running.action === "rollback"
        ? invoke<void>("helm_rollback", { ...target, revision: running.revision })
        : invoke<void>("helm_upgrade", { ...target, chart: running.chart, version: running.version, values: running.values });
    call.then(
      () => {
        setRunning(undefined);
        setDone(running.action === "rollback" ? `Rolled back to revision ${running.revision}` : "Upgraded");
        setReads((count) => count + 1);
      },
      (reason: ConnectError) => setRunning({ ...running, busy: false, error: reason.message }),
    );
  };

  return (
    <>
      <HelmReleases
        cluster={cluster}
        releases={releases}
        error={error}
        selected={release}
        onSelect={select}
        onRefresh={() => setReads((count) => count + 1)}
        values={values}
        history={history}
        detailError={detailError}
        done={done}
        onUpgrade={check.allowed ? () => setRunning({ action: "upgrade", chart: "", version: "", values: values ?? "" }) : undefined}
        onRollback={check.allowed ? (revision) => setRunning({ action: "rollback", revision }) : undefined}
        denied={denied}
      />
      {running && release && check.allowed && (
        <ConfirmDialog
          open
          title={running.action === "rollback" ? `Roll back release ${release.name} to revision ${running.revision}?` : `Upgrade release ${release.name}?`}
          where={
            <span>
              Helm release in <b>{release.namespace}</b> on <b>{cluster}</b>
            </span>
          }
          env={TAGS[environment]}
          prod={environment === "production"}
          confirmLabel={running.action === "rollback" ? "Roll back release" : "Upgrade release"}
          typeToConfirm={check.type && release.name}
          busy={running.busy}
          error={running.error}
          onConfirm={confirm}
          onCancel={() => setRunning(undefined)}
        >
          {running.action === "rollback" ? (
            `Helm applies the manifests and values of revision ${running.revision} again, as a new revision. Changes made since are undone.`
          ) : (
            <>
              <label>
                Chart{" "}
                <Input
                  className="wide"
                  value={running.chart}
                  placeholder="repo/chart, a path or oci://"
                  spellCheck={false}
                  onChange={(e) => setRunning({ ...running, chart: e.target.value, error: undefined })}
                />
              </label>{" "}
              <label>
                Version <Input className="short" value={running.version} placeholder="Latest" spellCheck={false} onChange={(e) => setRunning({ ...running, version: e.target.value })} />
              </label>
              <br />
              <label>
                Values, which replace the current ones
                <br />
                <textarea className="input mono" rows={8} spellCheck={false} value={running.values} onChange={(e) => setRunning({ ...running, values: e.target.value })} />
              </label>
              <br />
              It is {release.chart} now. Helm applies the chart with these values as a new revision.
            </>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
