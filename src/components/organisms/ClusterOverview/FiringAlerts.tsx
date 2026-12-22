import { useState } from "react";
import type { Alert, Firing } from "../../../alerts";
import { formatDuration, type HistorySource } from "../../../metrics";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./ClusterOverview.css";

type Props = {
  source: HistorySource;
  /** Absent while the source is read, and with `error`. */
  firing?: Firing;
  /** Why the source could not be read, which says nothing about the alerts. */
  error?: string;
  /** When the alerts were read, in milliseconds. */
  at: number;
};

/** The alerts shown before the rest is asked for. */
const SHOWN = 8;

const STATUS_OF: Partial<Record<string, Status>> = { critical: "fail", warning: "pend" };

/** The firing alerts of a cluster, from its PromQL source: severity, what each is about and for how long. */
export function FiringAlerts({ source, firing, error, at }: Props) {
  const [all, setAll] = useState(false);
  const alerts = firing?.alerts ?? [];
  return (
    <section className="ov-mini" aria-labelledby="ov-alerts">
      <h2 id="ov-alerts">
        Firing alerts{alerts.length > 0 && `, ${alerts.length}`}
        <span className="ov-more alert-source">{source.via === "service" ? `${source.namespace}/${source.name}` : source.url}</span>
      </h2>
      {error !== undefined ? (
        <p className="alert-row" role="alert">
          <StatusIcon status="unk" />
          <span>Cannot read the alerts, so some may be firing: {error}</span>
        </p>
      ) : !firing ? (
        <p className="faint">Reading the alerts...</p>
      ) : (
        <>
          {alerts.length === 0 ? (
            <p>This source has no firing alert.</p>
          ) : (
            <ul aria-label="Firing alerts">
              {(all ? alerts : alerts.slice(0, SHOWN)).map((alert, i) => (
                // Two series of one alert may differ only in a label that is not shown.
                <li key={i} className="alert-row">
                  <StatusIcon status={STATUS_OF[alert.severity] ?? "unk"} />
                  <span>
                    <span className="alert-name">{alert.name}</span>
                    <span className="alert-facts">{facts(alert, at)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {!all && alerts.length > SHOWN && (
            <Button size="sm" onClick={() => setAll(true)}>
              Show all {alerts.length}
            </Button>
          )}
          {firing.quiet.length > 0 && <p className="faint">Not listed, severity none: {firing.quiet.join(", ")}.</p>}
        </>
      )}
    </section>
  );
}

const facts = ({ severity, object, since }: Alert, at: number) =>
  [severity || "no severity", object, since === null ? "start unknown" : `for ${formatDuration(Math.max(0, at / 1000 - since))}`].filter(Boolean).join(", ");
