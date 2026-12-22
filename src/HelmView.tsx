import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import type { ConnectError } from "./App";
import { Button } from "./components/atoms/Button/Button";
import { agedSince } from "./components/molecules/Failure/Failure";
import { ResourceList } from "./components/organisms/ResourceList/ResourceList";
import { RELEASE_COLUMNS, releaseRows, type Release } from "./helm";
import type { Filter, Sort } from "./table";

/** The sidebar entry of the Helm releases, a view rather than a kind. */
export const HELM_VIEW = "kind:/HelmRelease";

type Props = {
  context: string;
  /** The cluster as Settings > Clusters names it. */
  cluster: string;
  /** The namespace of the context bar; undefined for all. */
  namespace?: string;
  /** Counts the changes the app made to a release: each one lists them again. */
  changes: number;
  onOpen: (release: { namespace: string; name: string }) => void;
  /** Closes the detail `onOpen` opened. */
  onClose: () => void;
};

/** The Helm releases of a connected cluster through its helm binary, read when the view opens and on Refresh. */
export function HelmView({ context, cluster, namespace, changes, onOpen, onClose }: Props) {
  const [releases, setReleases] = useState<Release[]>();
  const [readAt, setReadAt] = useState(0);
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);
  const [sort, setSort] = useState<Sort>({ column: "Status" });
  const [filter, setFilter] = useState<Filter>({});
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>();

  useEffect(() => {
    let current = true;
    invoke<Release[]>("helm_releases", { context }).then(
      (listed) => {
        if (!current) return;
        setReleases(listed);
        setReadAt(Date.now());
        setError(undefined);
      },
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, reads, changes]);

  const { rows, all, counts } = useMemo(() => releaseRows(releases ?? [], namespace, filter, sort), [releases, namespace, filter, sort]);
  const read = () => {
    setError(undefined);
    setReads((count) => count + 1);
  };

  return (
    <ResourceList
      label="Helm releases"
      cluster={cluster}
      namespace={namespace}
      columns={releases ? RELEASE_COLUMNS : []}
      unmanaged
      // shortcut: every row is rendered, as a cluster has tens of releases; window them as Rust does if one has thousands.
      rows={rows}
      offset={0}
      total={rows.length}
      count={rows.length}
      all={all}
      counts={counts}
      onRange={() => {}}
      loading={!releases && !error}
      error={error}
      asOf={releases && agedSince(readAt, Date.now())}
      onRetry={read}
      actions={
        <Button size="sm" onClick={read}>
          Refresh
        </Button>
      }
      filterBy={["name, namespace or chart", "name:, ns: or status: before a value, or any word"]}
      sort={sort}
      onSort={setSort}
      filter={filter}
      onFilter={setFilter}
      hiddenColumns={hiddenColumns}
      onHiddenColumns={setHiddenColumns}
      selectedKey={selected}
      onSelect={(key) => {
        const row = rows.find((row) => row.key === key);
        if (!row) return;
        setSelected(key);
        onOpen({ namespace: row.namespace, name: row.name });
      }}
      onClose={() => {
        setSelected(undefined);
        onClose();
      }}
    />
  );
}
