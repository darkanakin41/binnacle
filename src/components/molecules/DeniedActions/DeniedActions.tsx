import { useId, useState } from "react";
import type { Denial } from "../../../access";
import { Button } from "../../atoms/Button/Button";
import { LockIcon } from "../../atoms/LockIcon/LockIcon";
import "./DeniedActions.css";

/** An action as its button names it, and the id of its reason, for the `aria-describedby` of that button. */
export type Denied = { label: string; denial: Denial; reasonId: string };

type Props = {
  denied: Denied[];
  /** How many actions there are, the allowed ones too. */
  of?: number;
  /** Where the role applies; absent for the whole cluster. */
  namespace?: string;
};

/** The actions RBAC denies, on one line: one access request for them all, and on request why and how to check each. */
export function DeniedActions({ denied, of = 1, namespace }: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string>();
  const detailsId = useId();
  if (denied.length === 0) return null;
  const copy = (text: string, name: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(`${name} copied`),
      () => setCopied("Copy failed"),
    );
  const what = `Your role${namespace ? ` in ${namespace}` : ""} denies ${denied.length === 1 ? denied[0].label : `${denied.length} of ${of} actions`}.`;
  // Two actions may need the same right.
  const requests = [...new Set(denied.map(({ denial }) => denial.request))];
  return (
    <div className="denied-actions">
      <div className="denied-line">
        <LockIcon />
        <span className="denied-what" title={what}>
          {what}
        </span>
        <span className="faint" role="status">
          {copied}
        </span>
        <Button size="sm" variant="ghost" onClick={() => copy(requests.join("\n\n"), "Access request")}>
          Copy access request
        </Button>
        <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
          Details
        </Button>
      </div>
      {/* Hidden, not absent: the buttons are described by the reasons. */}
      <ul id={detailsId} hidden={!open}>
        {denied.map(({ label, denial, reasonId }) => (
          <li key={reasonId}>
            <strong>{label}</strong>
            <p id={reasonId}>{denial.reason}</p>
            <code>{denial.command}</code>
            <Button size="sm" aria-label={`Copy command for ${label}`} onClick={() => copy(denial.command, "Command")}>
              Copy command
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
