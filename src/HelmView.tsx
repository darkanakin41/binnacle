import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import { useDenial } from "./access";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { Input } from "./components/atoms/Input/Input";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { HelmReleases, type Release, type Revision } from "./components/organisms/HelmReleases/HelmReleases";
import type { ChartVersion, Repository } from "./components/organisms/HelmRepositories/HelmRepositories";
import { confirmation } from "./safety";

/** The sidebar entry of the Helm releases, a view rather than a kind. */
export const HELM_VIEW = "kind:/HelmRelease";

/** A repository that holds the chart of the release, with its versions newest first. */
type Source = { url: string; name: string; versions: string[] };

type Running = { busy?: boolean; error?: string } & (
  | { action: "rollback"; revision: number }
  // `sources` is undefined while the repositories are read; with none, the chart is typed as before.
  | { action: "upgrade"; chart: string; version: string; values: string; sources?: Source[]; source?: string }
);

/** The chart name in helm's `<chart>-<version>`: up to the first dash before a digit. */
export const chartName = (chart: string) => chart.match(/^(.*?)-v?\d/)?.[1] ?? chart;

/** The repositories of the cluster, or added by hand, that hold `chart`, each with its versions. */
async function sourcesOf(context: string, chart: string): Promise<Source[]> {
  const repositories = await invoke<Repository[]>("helm_repositories", { context }).catch(() => []);
  const candidates = repositories.filter((repository) => !repository.url.startsWith("oci://") || repository.users.some((user) => user.chart === chart));
  const found = await Promise.allSettled(
    candidates.map(async (repository) => ({
      url: repository.url,
      name: repository.name,
      versions: (await invoke<ChartVersion[]>("helm_chart_versions", { url: repository.url, chart })).map((one) => one.version),
    })),
  );
  return found.flatMap((one) => (one.status === "fulfilled" && one.value.versions.length > 0 ? [one.value] : []));
}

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

  const upgrade = () => {
    if (!release) return;
    setRunning({ action: "upgrade", chart: "", version: "", values: values ?? "" });
    sourcesOf(context, chartName(release.chart)).then((sources) =>
      // Only into the dialog still open for this upgrade, keeping what the user typed meanwhile.
      setRunning((now) => (now?.action === "upgrade" && now.sources === undefined ? { ...now, sources, source: sources[0]?.url, version: sources[0]?.versions[0] ?? now.version } : now)),
    );
  };

  const confirm = () => {
    if (!running || !release) return;
    const target = { context, namespace: release.namespace, name: release.name };
    const source = running.action === "upgrade" ? running.sources?.find((one) => one.url === running.source) : undefined;
    if (running.action === "upgrade" && !source && !running.chart.trim()) return setRunning({ ...running, error: "Enter the chart to upgrade to." });
    setRunning({ ...running, busy: true, error: undefined });
    const call =
      running.action === "rollback"
        ? invoke<void>("helm_rollback", { ...target, revision: running.revision })
        : source
          ? invoke<void>("helm_upgrade_from_repository", {
              ...target,
              url: source.url,
              chart: chartName(release.chart),
              version: running.version || source.versions[0],
              values: running.values,
            })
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
        onUpgrade={check.allowed ? upgrade : undefined}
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
          ) : running.sources === undefined ? (
            <>
              <p className="faint">Looking for {chartName(release.chart)} in the chart repositories...</p>
              It is {release.chart} now.
            </>
          ) : running.sources.length > 0 ? (
            <>
              <label>
                Repository{" "}
                <select
                  className="input"
                  value={running.source}
                  onChange={(e) => {
                    const source = running.sources?.find((one) => one.url === e.target.value);
                    setRunning({ ...running, source: e.target.value, version: source?.versions[0] ?? "" });
                  }}
                >
                  {running.sources.map((one) => (
                    <option key={one.url} value={one.url}>
                      {one.name} ({one.url})
                    </option>
                  ))}
                </select>
              </label>{" "}
              <label>
                Version{" "}
                <select className="input" value={running.version} onChange={(e) => setRunning({ ...running, version: e.target.value })}>
                  {running.sources
                    .find((one) => one.url === running.source)
                    ?.versions.map((version) => (
                      <option key={version} value={version}>
                        {version}
                      </option>
                    ))}
                </select>
              </label>
              <br />
              <label>
                Values, which replace the current ones
                <br />
                <textarea className="input mono" rows={10} spellCheck={false} value={running.values} onChange={(e) => setRunning({ ...running, values: e.target.value })} />
              </label>
              <br />
              It is {release.chart} now. Helm applies {chartName(release.chart)} {running.version} with these values as a new revision.
            </>
          ) : (
            <>
              <p className="faint">No chart repository of the cluster holds {chartName(release.chart)}: name the chart.</p>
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
                <textarea className="input mono" rows={10} spellCheck={false} value={running.values} onChange={(e) => setRunning({ ...running, values: e.target.value })} />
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
