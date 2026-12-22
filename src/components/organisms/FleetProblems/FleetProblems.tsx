import { environmentOf, displayName, type AllClusterSettings } from "../../../clusters";
import type { ConcernAction, ConcernView } from "../../../overview";
import type { FleetRead } from "../../../useFleet";
import { Button } from "../../atoms/Button/Button";
import { EnvTag } from "../../atoms/EnvTag/EnvTag";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { Failure } from "../../molecules/Failure/Failure";
import { ConcernRow, concernKey } from "../ClusterOverview/ConcernRow";
import "./FleetProblems.css";

type Props = {
  /** The connected clusters, in tab order. */
  contexts: string[];
  settings?: AllClusterSettings;
  reads: Record<string, FleetRead>;
  /** Reads one cluster again. */
  onRead: (context: string) => void;
  onOpen: (context: string, resource: ConcernAction["resource"], view: ConcernView) => void;
};

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const time = (at: number) => new Date(at).toLocaleTimeString("en-GB");

/** What needs attention on every connected cluster, one section each, with the clusters that could not be read. */
export function FleetProblems({ contexts, settings, reads, onRead, onOpen }: Props) {
  const of = (test: (one: FleetRead) => unknown) => contexts.filter((context) => test(reads[context] ?? {})).length;
  const problems = contexts.reduce((sum, context) => sum + (reads[context]?.read?.overview.concerns.length ?? 0), 0);
  const [reading, failed, unread] = [of((one) => one.reading), of((one) => one.error && !one.reading), of((one) => !one.read && !one.error && !one.reading)];
  const summary = [
    `${count(problems, "problem")} on ${of((one) => one.read?.overview.concerns.length)} of ${count(contexts.length, "cluster")}`,
    reading > 0 && `reading ${reading}`,
    failed > 0 && `${failed} could not be read`,
    unread > 0 && `${unread} not read yet`,
  ];
  return (
    <div className="fleet" data-region="list" tabIndex={0}>
      <div className="ov-head">
        <h1>Problems of all clusters</h1>
        <span className="faint" role="status">
          {summary.filter(Boolean).join(", ")}
        </span>
        <Button size="sm" onClick={() => contexts.forEach(onRead)}>
          Refresh
        </Button>
      </div>
      {contexts.map((context) => {
        const { reading, read, at, error } = reads[context] ?? {};
        const name = displayName(context, settings?.[context]);
        const { concerns = [], failures = [], healthy = 0 } = read?.overview ?? {};
        // Without a PromQL source its note is the same on every cluster, so only what failed shows.
        const notes = settings?.[context]?.metrics?.history ? read?.notes : failures;
        return (
          <section key={context} className="ov-attn" aria-label={name}>
            <div className="ov-attn-head">
              <StatusIcon status={!read || error ? "unk" : (concerns[0]?.status ?? (failures.length > 0 ? "unk" : "ok"))} />
              <h2>
                {name} <EnvTag environment={environmentOf(context, settings?.[context])} />
              </h2>
              <span className="faint">
                {[read && count(concerns.length, "problem"), reading ? "reading..." : at && !error && `read at ${time(at)}`].filter(Boolean).join(", ")}
              </span>
            </div>
            {error && (
              <Failure title={`Cannot read ${name}`} error={error} note={read && at && `Showing the problems read at ${time(at)}.`} onRetry={() => onRead(context)} />
            )}
            {concerns.length > 0 && (
              <ul aria-label={`Problems of ${name}`}>
                {concerns.map((concern) => (
                  <ConcernRow key={concernKey(concern)} concern={concern} cluster={name} onOpen={(resource, view) => onOpen(context, resource, view)} />
                ))}
              </ul>
            )}
            {read && concerns.length === 0 && (
              <p className="ov-row ov-rest">
                <StatusIcon status={failures.length > 0 ? "unk" : "ok"} />
                <span>{failures.length > 0 ? "Nothing found, but some checks failed." : `Nothing needs attention: ${count(healthy, "object")} checked.`}</span>
              </p>
            )}
            {notes?.map((note) => (
              <p key={note} className="ov-row ov-rest faint">
                <StatusIcon status="unk" />
                <span>{note}</span>
              </p>
            ))}
            {!read && !error && !reading && <p className="ov-row ov-rest faint">Not read yet.</p>}
          </section>
        );
      })}
    </div>
  );
}
