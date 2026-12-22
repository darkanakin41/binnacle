import type { ReactNode } from "react";
import type { Status } from "../../../theme/status";
import { Pill } from "../../atoms/Pill/Pill";
import "./DetailHeader.css";

type Props = {
  kind: string;
  name: string;
  status?: Status;
  /** The reason shown in the pill, such as CrashLoopBackOff; defaults to the status label. */
  reason?: string;
  meta?: string[];
  /** A ManagedBy block. */
  provenance?: ReactNode;
  actions?: ReactNode;
  /** The object is still being read: the name is known, the rest is not. */
  loading?: boolean;
};

export function DetailHeader({ kind, name, status, reason, meta = [], provenance, actions, loading }: Props) {
  return (
    <header className="dhead" aria-busy={loading || undefined} data-keys>
      <div className="dtitle">
        <span className="kind">{kind}</span>
        <h2 title={name}>{name}</h2>
      </div>
      {loading ? (
        <div className="dmeta">
          <span className="skel" style={{ width: 120, height: 20 }} />
          <span className="skel" style={{ width: 220 }} />
        </div>
      ) : (
        <>
          <div className="dmeta">
            {status && <Pill status={status}>{reason}</Pill>}
            {meta.map((m) => (
              <span key={m}>{m}</span>
            ))}
          </div>
          {provenance}
          {actions && <div className="dactions">{actions}</div>}
        </>
      )}
    </header>
  );
}
