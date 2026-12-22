import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import { useDenial } from "./access";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { ActionResult } from "./components/molecules/ActionResult/ActionResult";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { HelmRelease } from "./components/organisms/HelmRelease/HelmRelease";
import type { ChartVersion, Repository } from "./components/organisms/HelmRepositories/HelmRepositories";
import { HelmUpgrade, type Source, type Target } from "./components/organisms/HelmUpgrade/HelmUpgrade";
import { chartName, type Revision } from "./helm";
import { confirmation } from "./safety";

/** A Helm release, as `helm_values` and `helm_history` take it. */
export type ReleaseTarget = { context: string; namespace: string; name: string };

const PREFIX = "release:";

/** The workspace view of a release; JSON, as a context name may hold slashes. */
export const releaseView = (target: ReleaseTarget) => PREFIX + JSON.stringify(target);

export function viewRelease(view: string): ReleaseTarget | undefined {
  return view.startsWith(PREFIX) ? JSON.parse(view.slice(PREFIX.length)) : undefined;
}

type Running = { busy?: boolean; error?: string } & ({ action: "rollback"; revision: number } | { action: "upgrade"; to: Target });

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

/** One Helm release through the helm binary of its cluster, read when the view opens, with upgrade and rollback. */
export function HelmReleaseView({ context, namespace, name, settings, onChanged }: ReleaseTarget & { settings?: ClusterSettings; onChanged: () => void }) {
  const environment = environmentOf(context, settings);
  const [read, setRead] = useState<{ values: string; history: Revision[] }>();
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);
  // The values and the revision the upgrade starts from, and where its chart is, once found.
  const [upgrading, setUpgrading] = useState<{ values: string; now: Revision; sources?: Source[] }>();
  const [running, setRunning] = useState<Running>();
  const [done, setDone] = useState<{ title: string; at: Date }>();

  useEffect(() => {
    let current = true;
    const target = { context, namespace, name };
    Promise.all([invoke<string>("helm_values", target), invoke<Revision[]>("helm_history", target)]).then(
      ([values, history]) => {
        if (!current) return;
        setRead({ values, history });
        setError(undefined);
      },
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, namespace, name, reads]);

  const check = confirmation("helm", "object", environment, settings?.safety);
  // Helm records each revision in a Secret of the release namespace; the API server checks the rest as helm goes.
  const denied = useDenial(check.allowed ? "create" : undefined, { context, group: "", kind: "Secret", namespace, name: "" });

  const upgrade = () => {
    if (!read) return;
    const now = read.history[read.history.length - 1];
    setUpgrading({ values: read.values, now });
    // Only into the upgrade still open.
    sourcesOf(context, chartName(now.chart)).then((sources) => setUpgrading((open) => (open?.sources ? open : open && { ...open, sources })));
  };

  const confirm = () => {
    if (!running) return;
    const target = { context, namespace, name };
    setRunning({ ...running, busy: true, error: undefined });
    const call =
      running.action === "rollback"
        ? invoke<void>("helm_rollback", { ...target, revision: running.revision })
        : running.to.source
          ? invoke<void>("helm_upgrade_from_repository", { ...target, url: running.to.source.url, chart: running.to.chart, version: running.to.version, values: running.to.values })
          : invoke<void>("helm_upgrade", { ...target, chart: running.to.chart, version: running.to.version, values: running.to.values });
    call.then(
      () => {
        setRunning(undefined);
        setUpgrading(undefined);
        setDone({ title: running.action === "rollback" ? `Rolled back to revision ${running.revision}` : "Upgraded", at: new Date() });
        setReads((count) => count + 1);
        onChanged();
      },
      (reason: ConnectError) => setRunning({ ...running, busy: false, error: reason.message }),
    );
  };

  return (
    <>
      <HelmRelease
        name={name}
        namespace={namespace}
        values={read?.values}
        history={read?.history}
        error={error}
        onRetry={() => {
          setError(undefined);
          setReads((count) => count + 1);
        }}
        result={done && <ActionResult status="ok" title={done.title} at={done.at} onDismiss={() => setDone(undefined)} />}
        onUpgrade={check.allowed ? upgrade : undefined}
        onRollback={check.allowed ? (revision) => setRunning({ action: "rollback", revision }) : undefined}
        denied={denied}
        upgrade={
          // Stays open while an outage makes the cluster read-only, so the new values are not lost.
          upgrading && (
            <HelmUpgrade
              name={name}
              namespace={namespace}
              {...upgrading}
              onUpgrade={check.allowed ? (to) => setRunning({ action: "upgrade", to }) : undefined}
              onClose={() => setUpgrading(undefined)}
            />
          )
        }
      />
      {running && check.allowed && (
        <ConfirmDialog
          open
          title={running.action === "rollback" ? `Roll back release ${name} to revision ${running.revision}?` : `Upgrade release ${name}?`}
          where={
            <span>
              Helm release in <b>{namespace}</b> on <b>{displayName(context, settings)}</b>
            </span>
          }
          env={TAGS[environment]}
          prod={environment === "production"}
          confirmLabel={running.action === "rollback" ? "Roll back release" : "Upgrade release"}
          typeToConfirm={check.type && name}
          busy={running.busy}
          error={running.error}
          onConfirm={confirm}
          onCancel={() => setRunning(undefined)}
        >
          {running.action === "rollback"
            ? `Helm applies the manifests and values of revision ${running.revision} again, as a new revision. Changes made since are undone.`
            : `Helm applies ${running.to.chart} ${running.to.version || "at its latest version"} with ${running.to.values === upgrading?.values ? "the values it has now" : "the new values, which replace the current ones"}, as a new revision.`}
        </ConfirmDialog>
      )}
    </>
  );
}
