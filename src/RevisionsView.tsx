import { invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from "react";
import { stringify } from "yaml";
import type { Denial } from "./access";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
import { ActionButton } from "./components/molecules/ActionButton/ActionButton";
import { DeniedActions } from "./components/molecules/DeniedActions/DeniedActions";
import { Failure } from "./components/molecules/Failure/Failure";
import { age } from "./components/organisms/ResourceList/columns";
import { Table, type Column } from "./components/organisms/Table/Table";
import { imagesOf, tagOf, templateChanges, type Revision } from "./revisions";
import "./RevisionsView.css";

// The editor loads on the first diff, so it stays out of the start-up bundle.
const YamlDiff = lazy(() => import("./components/organisms/YamlView/YamlDiff").then(({ YamlDiff }) => ({ default: YamlDiff })));

type Props = {
  resource: Resource;
  /** The revision the Deployment names, whose change reads the list again. */
  now?: string;
  /** The `revisionHistoryLimit` of the Deployment. */
  limit?: number;
  /** Reviews a rollback; absent in read-only mode. */
  onRollback?: (revision: Revision) => void;
  denied?: Denial | null;
  /** Says what deploys the object and may undo the rollback. */
  guard?: ReactNode;
};

type Shown = Revision & { changes?: string[] };

const columns: Column<Shown>[] = [
  { key: "revision", header: "Rev.", width: 64, render: ({ revision }) => revision },
  { key: "image", header: "Image tag", width: 120, render: ({ template }) => <span title={imagesOf(template).join("\n")}>{imagesOf(template).map(tagOf).join(", ")}</span> },
  {
    key: "change",
    header: "Change",
    render: ({ changes, current, reused }) => {
      const parts = [changes && (changes.join(", ") || "None"), reused && "rolled out again"].filter(Boolean).join(", ");
      return (
        <span title={parts}>
          {current && <b className="revs-now">Running now{parts && ". "}</b>}
          {parts || (!current && "Oldest kept")}
        </span>
      );
    },
  },
  { key: "age", header: "Age", width: 64, numeric: true, render: ({ created, reused }) => <span title={`${reused ? "First rolled out" : "Rolled out"} ${new Date(created).toLocaleString()}`}>{age(created)}</span> },
];

/** The Revisions tab of a Deployment: the revisions Kubernetes keeps, each compared with the running one, and the way back to it. */
export function Revisions({ resource: { context, namespace, name }, now, limit = 10, onRollback, denied, guard }: Props) {
  const [revisions, setRevisions] = useState<Revision[]>();
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);
  const [picked, setPicked] = useState<number>();
  const reasonId = useId();

  useEffect(() => {
    let live = true;
    invoke<Revision[]>("deployment_revisions", { context, namespace, name }).then(
      (read) => {
        if (!live) return;
        setRevisions(read);
        setError(undefined);
      },
      (reason: ConnectError) => live && setError(reason.message),
    );
    return () => {
      live = false;
    };
  }, [context, namespace, name, now, reads]);

  const current = revisions?.find((revision) => revision.current);
  const selected = revisions?.find(({ revision }) => revision === picked) ?? revisions?.find((revision) => !revision.current);
  const rows = (revisions ?? []).map((revision, i, all): Shown => ({ ...revision, changes: all[i + 1] && templateChanges(all[i + 1].template, revision.template) }));
  const differs = current && selected && templateChanges(current.template, selected.template).join(", ");

  return (
    <div className="revs">
      <div className="revs-body">
        <div className="revs-list" tabIndex={0} role="group" aria-label="Revision history">
          {error && <Failure title="Cannot read the revisions" error={error} onRetry={() => setReads((count) => count + 1)} />}
          {(revisions || !error) && (
            <Table
              label="Revisions"
              columns={columns}
              rows={rows}
              rowKey={({ revision }) => String(revision)}
              selectedKey={selected && String(selected.revision)}
              onSelect={(key) => setPicked(Number(key))}
              loading={!revisions}
              empty="No revision yet."
            />
          )}
          <p className="faint">
            Kubernetes keeps {limit} old revision{limit === 1 ? "" : "s"} of this Deployment.
          </p>
        </div>
        {current && (
          <section className="revs-diff" aria-label="Comparison">
            {!selected || selected.current ? (
              <p className="faint">{revisions!.length > 1 ? `Revision ${current.revision} runs now. Pick another one to compare it with.` : "There is no older revision to compare with."}</p>
            ) : (
              <>
                <h3>
                  Revision {selected.revision} compared with {current.revision}, running now <span className="faint">{differs || "No change"}</span>
                </h3>
                {onRollback && guard}
                <Suspense fallback={<p className="faint revs-opening">Opening the diff...</p>}>
                  <YamlDiff
                    label={`Pod template of ${name}`}
                    a={{ name: `Revision ${current.revision}`, text: stringify(current.template, { lineWidth: 0 }) }}
                    b={{ name: `Revision ${selected.revision}`, text: stringify(selected.template, { lineWidth: 0 }) }}
                  />
                </Suspense>
                {onRollback && (
                  <div className="applybar">
                    <ActionButton onClick={() => onRollback(selected)} denied={denied} reasonId={reasonId} disabled={!differs}>
                      {`Roll back to revision ${selected.revision}`}
                    </ActionButton>
                    {denied ? (
                      <DeniedActions denied={[{ label: "Roll back", denial: denied, reasonId }]} namespace={namespace} />
                    ) : (
                      <span className="faint">You review the change before it is applied.</span>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
