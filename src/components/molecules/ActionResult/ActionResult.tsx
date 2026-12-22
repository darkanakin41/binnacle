import type { ReactNode } from "react";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./ActionResult.css";

type Props = {
  status: Status;
  /** What happened, such as "Restarted". */
  title: string;
  at: Date;
  /** What it leads to, such as how the rollout goes. */
  children?: ReactNode;
  /** The pods of a rollout that run the new revision, of the wanted ones. */
  progress?: { value: number; max: number };
  /** The label of the button, for a result that ends with more than its line. */
  dismiss?: string;
  onDismiss: () => void;
};

/** What the last action on an object did, until the user dismisses it. */
export function ActionResult({ status, title, at, children, progress, dismiss = "Dismiss", onDismiss }: Props) {
  return (
    <section className={`aresult ${status}`} aria-label="Result of the last action">
      <StatusIcon status={status} />
      <div className="aresult-body">
        <strong role="status">{title}</strong>
        {children && <p>{children}</p>}
        {progress && <progress aria-label="Pods on the new revision" {...progress} />}
      </div>
      <time className="faint" dateTime={at.toISOString()}>
        {at.toLocaleTimeString("en-GB")}
      </time>
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        {dismiss}
      </Button>
    </section>
  );
}
