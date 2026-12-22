import { useId, useState } from "react";
import type { Denial } from "../../../access";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { Pill } from "../../atoms/Pill/Pill";
import { DeniedActions } from "../../molecules/DeniedActions/DeniedActions";
import { Tabs } from "../../molecules/Tabs/Tabs";
import "./HelmReleases.css";

/** A release as the `helm_releases` command lists it. */
export type Release = { name: string; namespace: string; revision: string; updated: string; status: string; chart: string; appVersion: string };
/** A revision as the `helm_history` command lists it, oldest first. */
export type Revision = { revision: number; updated: string; status: string; chart: string; appVersion: string; description: string };

type Props = {
  cluster: string;
  /** Undefined while helm lists them. */
  releases?: Release[];
  /** Why helm could not list them, such as a missing binary. */
  error?: string;
  selected?: Release;
  onSelect: (release: Release) => void;
  onRefresh: () => void;
  /** The values the user gave the selected release, as YAML; undefined while read. */
  values?: string;
  history?: Revision[];
  detailError?: string;
  /** What the last upgrade or rollback did. */
  done?: string;
  /** Absent when the safety settings refuse the writes; undefined `denied` waits for the access review. */
  onUpgrade?: () => void;
  onRollback?: (revision: number) => void;
  denied?: Denial | null;
};

// helm prints its own time formats; their first 19 characters are the date and the time to the second.
const when = (updated: string) => updated.slice(0, 19).replace("T", " ");

// Superseded and uninstalled revisions are history, not problems.
const STATUS: Record<string, Status> = { deployed: "ok", failed: "fail", unknown: "fail", superseded: "unk", uninstalled: "unk" };
const status = (text: string): Status => STATUS[text] ?? "pend";

/** The Helm releases of a cluster, and the values and history of the one selected, with upgrade and rollback. */
export function HelmReleases(props: Props) {
  const { cluster, releases, error, selected, onSelect, onRefresh, values, history, detailError, done, onUpgrade, onRollback, denied } = props;
  const [tab, setTab] = useState<"values" | "history">("values");
  const reasonId = useId();
  const writes = denied !== undefined;
  const current = history && Math.max(...history.map((one) => one.revision));
  const same = (release: Release) => release.namespace === selected?.namespace && release.name === selected?.name;

  return (
    <section className="helm" aria-label="Helm releases" data-region="list">
      <header className="helm-head">
        <h1>
          Helm releases <span className="faint">{cluster}</span>
        </h1>
        <Button size="sm" onClick={onRefresh}>
          Refresh
        </Button>
      </header>
      {error ? (
        <p role="alert" className="helm-pad">
          {error}
        </p>
      ) : !releases ? (
        <p className="faint helm-pad">Asking helm...</p>
      ) : releases.length === 0 ? (
        <p className="faint helm-pad">No Helm releases on this cluster.</p>
      ) : (
        <table className="helm-table" aria-label="Releases">
          <thead>
            <tr>
              <th>Name</th>
              <th>Namespace</th>
              <th>Status</th>
              <th>Revision</th>
              <th>Chart</th>
              <th>App version</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {releases.map((release) => (
              <tr key={`${release.namespace}/${release.name}`} className={same(release) ? "sel" : undefined}>
                <td>
                  <button type="button" className="helm-name" onClick={() => onSelect(release)} aria-pressed={same(release)}>
                    {release.name}
                  </button>
                </td>
                <td>{release.namespace}</td>
                <td>
                  <Pill status={status(release.status)}>{release.status}</Pill>
                </td>
                <td>{release.revision}</td>
                <td className="mono">{release.chart}</td>
                <td>{release.appVersion}</td>
                <td>{when(release.updated)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected && (
        <section className="helm-detail" aria-label={`Release ${selected.name}`}>
          <header className="helm-head">
            <h2>
              {selected.name} <span className="faint">in {selected.namespace}</span>
            </h2>
            {done && <span role="status">{done}</span>}
            {onUpgrade && writes && (
              <Button size="sm" onClick={onUpgrade} disabled={!!denied} aria-describedby={denied ? reasonId : undefined}>
                Upgrade
              </Button>
            )}
          </header>
          {denied && <DeniedActions denied={[{ label: "Upgrade", denial: denied, reasonId }]} namespace={selected.namespace} />}
          {detailError && <p role="alert">{detailError}</p>}
          <Tabs
            label="Release"
            tabs={[
              { value: "values", label: "Values" },
              { value: "history", label: "History" },
            ]}
            value={tab}
            onChange={setTab}
          >
            {tab === "values" ? (
              values === undefined ? (
                <p className="faint">Reading the values...</p>
              ) : values === "" ? (
                <p className="faint">No values given: the release runs on the chart defaults.</p>
              ) : (
                <pre className="helm-values" aria-label="Values">
                  {values}
                </pre>
              )
            ) : !history ? (
              <p className="faint">Reading the history...</p>
            ) : (
              <table className="helm-table" aria-label="History">
                <thead>
                  <tr>
                    <th>Revision</th>
                    <th>Status</th>
                    <th>Chart</th>
                    <th>App version</th>
                    <th>Updated</th>
                    <th>Description</th>
                    <th>
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[...history].reverse().map((revision) => (
                    <tr key={revision.revision}>
                      <td>{revision.revision}</td>
                      <td>
                        <Pill status={status(revision.status)}>{revision.status}</Pill>
                      </td>
                      <td className="mono">{revision.chart}</td>
                      <td>{revision.appVersion}</td>
                      <td>{when(revision.updated)}</td>
                      <td>{revision.description}</td>
                      <td>
                        {onRollback && writes && revision.revision !== current && (
                          <Button
                            size="sm"
                            onClick={() => onRollback(revision.revision)}
                            disabled={!!denied}
                            aria-describedby={denied ? reasonId : undefined}
                            aria-label={`Roll back to revision ${revision.revision}`}
                          >
                            Roll back
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Tabs>
        </section>
      )}
    </section>
  );
}
