import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import { displayName, type ClusterSettings } from "./clusters";
import type { Release } from "./components/organisms/HelmReleases/HelmReleases";
import {
  HelmRepositories,
  type Chart,
  type ChartFiles,
  type ChartUse,
  type ChartVersion,
  type Repository,
} from "./components/organisms/HelmRepositories/HelmRepositories";

/** The sidebar entry of the chart repositories, a view rather than a kind. */
export const HELM_REPOSITORIES_VIEW = "kind:/HelmRepository";

const savedUsername = (url: string) => invoke<string | null>("helm_repository_username", { url });

/** The version of `chart` a Helm release runs, from its `<chart>-<version>` text, or undefined for another chart. */
export function releaseVersion(release: Release, chart: string) {
  const version = release.chart.startsWith(`${chart}-`) ? release.chart.slice(chart.length + 1) : "";
  return /^v?\d/.test(version) ? version : undefined;
}

/** The chart repositories a cluster uses or the user added, read when the view opens and on Refresh. */
export function HelmRepositoriesView({ context, settings }: { context: string; settings?: ClusterSettings }) {
  const [repositories, setRepositories] = useState<Repository[]>();
  const [error, setError] = useState<string>();
  const [charts, setCharts] = useState<Record<string, { charts?: Chart[]; error?: string }>>({});
  const [releases, setReleases] = useState<Release[]>([]);
  const [selected, setSelected] = useState<{ url: string; chart: string }>();
  const [versions, setVersions] = useState<ChartVersion[]>();
  const [versionsError, setVersionsError] = useState<string>();
  const [version, setVersion] = useState<string>();
  const [files, setFiles] = useState<ChartFiles>();
  const [filesError, setFilesError] = useState<string>();
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let current = true;
    invoke<Repository[]>("helm_repositories", { context }).then(
      (listed) => {
        if (!current) return;
        setRepositories(listed);
        setError(undefined);
      },
      (reason: ConnectError) => current && setError(reason.message),
    );
    // Only to show which version each release runs: without helm, the view still lists the repositories.
    invoke<Release[]>("helm_releases", { context }).then(
      (listed) => current && setReleases(listed),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [context, reads]);

  useEffect(() => {
    if (!selected) return;
    let current = true;
    setVersions(undefined);
    setVersionsError(undefined);
    invoke<ChartVersion[]>("helm_chart_versions", selected).then(
      (listed) => {
        if (!current) return;
        setVersions(listed);
        setVersion((chosen) => chosen ?? listed[0]?.version);
      },
      (reason: ConnectError) => current && setVersionsError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [selected, reads]);

  useEffect(() => {
    if (!selected || !version) return;
    let current = true;
    setFiles(undefined);
    setFilesError(undefined);
    invoke<ChartFiles>("helm_chart_files", { ...selected, version }).then(
      (read) => current && setFiles(read),
      (reason: ConnectError) => current && setFilesError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [selected, version, reads]);

  const load = (url: string) => {
    setCharts((all) => ({ ...all, [url]: {} }));
    invoke<Chart[]>("helm_repository_charts", { url }).then(
      (listed) => setCharts((all) => ({ ...all, [url]: { charts: listed } })),
      (reason: ConnectError) => setCharts((all) => ({ ...all, [url]: { error: reason.message } })),
    );
  };

  // Read once while loaded or listed; read again after a refusal, as credentials may have been set since.
  const open = (repository: Repository) => {
    const known = charts[repository.url];
    if (!repository.url.startsWith("oci://") && (!known || known.error)) load(repository.url);
  };

  const refresh = () => {
    setReads((count) => count + 1);
    Object.keys(charts).forEach(load);
  };

  const select = (url: string, chart: string) => {
    setSelected({ url, chart });
    setVersion(undefined);
    setFiles(undefined);
  };

  const chart = selected?.chart ?? "";
  const usedBy: ChartUse[] = [
    ...(repositories?.find((one) => one.url === selected?.url)?.users.filter((user) => user.chart === chart) ?? []),
    ...releases.flatMap((release) => {
      const runs = releaseVersion(release, chart);
      return runs === undefined ? [] : [{ kind: "Helm release", namespace: release.namespace, name: release.name, version: runs }];
    }),
  ];

  return (
    <HelmRepositories
      cluster={displayName(context, settings)}
      repositories={repositories}
      error={error}
      charts={charts}
      onOpen={open}
      onRefresh={refresh}
      selected={selected}
      onSelect={select}
      versions={versions}
      versionsError={versionsError}
      version={version}
      onVersion={setVersion}
      files={files}
      filesError={filesError}
      usedBy={usedBy}
      onAdd={(name, url) => invoke<void>("add_helm_repository", { name, url }).then(() => setReads((count) => count + 1))}
      onRemove={(url) => invoke<void>("remove_helm_repository", { url }).then(() => setReads((count) => count + 1), (reason: ConnectError) => setError(reason.message))}
      savedUsername={savedUsername}
      onSaveCredentials={(url, username, password) =>
        invoke<void>("save_helm_repository_credentials", { url, username, password }).then(refresh)
      }
    />
  );
}
