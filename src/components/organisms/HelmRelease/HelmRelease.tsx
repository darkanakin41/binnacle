import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Denial } from "../../../access";
import { helmStatus, helmTime, type Revision } from "../../../helm";
import { Pill } from "../../atoms/Pill/Pill";
import { ActionButton } from "../../molecules/ActionButton/ActionButton";
import { DeniedActions } from "../../molecules/DeniedActions/DeniedActions";
import { Failure } from "../../molecules/Failure/Failure";
import { Tabs } from "../../molecules/Tabs/Tabs";
import { DetailHeader } from "../DetailHeader/DetailHeader";
import "../ResourceDetail/ResourceDetail.css";
import "./HelmRelease.css";

type Props = {
  name: string;
  namespace: string;
  /** The values the user gave the release, as YAML; undefined while read. */
  values?: string;
  /** Oldest first; undefined while read. */
  history?: Revision[];
  error?: string;
  onRetry: () => void;
  /** What the last upgrade or rollback did. */
  result?: ReactNode;
  /** Absent when the safety settings refuse the writes; undefined `denied` waits for the access review. */
  onUpgrade?: () => void;
  onRollback?: (revision: number) => void;
  denied?: Denial | null;
  /** The upgrade in progress, in place of the detail. */
  upgrade?: ReactNode;
};

/** The detail of a Helm release: its values and its history, with upgrade and rollback. */
export function HelmRelease({ name, namespace, values, history, error, onRetry, result, onUpgrade, onRollback, denied, upgrade }: Props) {
  const [tab, setTab] = useState<"values" | "history">("values");
  const reasonId = useId();
  const root = useRef<HTMLElement>(null);
  const now = history?.[history.length - 1];

  // The upgrade replaces the header, so the button that opened it is new when the upgrade ends.
  const upgraded = useRef(false);
  useEffect(() => {
    if (upgraded.current && !upgrade) (root.current?.querySelector<HTMLButtonElement>(".dactions button") ?? root.current)?.focus();
    upgraded.current = !!upgrade;
  }, [!!upgrade]);

  if (upgrade)
    return (
      <section ref={root} className="detail" aria-label={`Release ${name}`}>
        {upgrade}
      </section>
    );
  return (
    <section ref={root} className="detail" aria-label={`Release ${name}`} data-region="detail" tabIndex={-1}>
      <DetailHeader
        kind="Release"
        name={name}
        loading={!history && !error}
        status={now && helmStatus(now.status)}
        reason={now?.status}
        meta={[namespace, ...(now ? [now.chart, `revision ${now.revision}`] : [])]}
        actions={
          onUpgrade &&
          values !== undefined && (
            <>
              <ActionButton onClick={onUpgrade} denied={denied} reasonId={reasonId}>
                Upgrade
              </ActionButton>
              {denied && <DeniedActions denied={[{ label: "Upgrade and Roll back", denial: denied, reasonId }]} namespace={namespace} />}
            </>
          )
        }
      />
      {error && (
        <div className="detail-failure">
          <Failure title={`Cannot read release ${name}`} error={error} onRetry={onRetry} />
        </div>
      )}
      <Tabs
        label="Views"
        tabs={[
          { value: "values", label: "Values" },
          { value: "history", label: "History", count: history?.length },
        ]}
        value={tab}
        onChange={setTab}
      >
        {result}
        <div className="dbody" tabIndex={0}>
          {tab === "values" ? (
            values === undefined ? (
              !error && <p className="faint">Reading the values...</p>
            ) : values === "" ? (
              <p className="faint">No values given: the release runs on the chart defaults.</p>
            ) : (
              <pre className="helm-values" aria-label="Values">
                {values}
              </pre>
            )
          ) : !history ? (
            !error && <p className="faint">Reading the history...</p>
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
                      <Pill status={helmStatus(revision.status)}>{revision.status}</Pill>
                    </td>
                    <td className="mono">{revision.chart}</td>
                    <td>{revision.appVersion}</td>
                    <td>{helmTime(revision.updated)}</td>
                    <td>{revision.description}</td>
                    <td>
                      {onRollback && revision !== now && (
                        <ActionButton onClick={() => onRollback(revision.revision)} denied={denied} reasonId={reasonId} aria-label={`Roll back to revision ${revision.revision}`}>
                          Roll back
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Tabs>
    </section>
  );
}
