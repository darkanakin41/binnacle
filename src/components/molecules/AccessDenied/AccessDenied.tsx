import { useState } from "react";
import type { Denial } from "../../../access";
import { Button } from "../../atoms/Button/Button";
import "./AccessDenied.css";

type Props = {
  denial: Denial;
  /** Set for a whole view the user may not see, such as a locked kind; absent, it sits under a disabled action. */
  title?: string;
  /** The id of the reason, for the `aria-describedby` of the disabled action. */
  reasonId?: string;
};

/** Why RBAC denies the user something, the `kubectl auth can-i` command that checks it, and an access request to copy. */
export function AccessDenied({ denial, title, reasonId }: Props) {
  const [copied, setCopied] = useState<string>();
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(`${what} copied`),
      () => setCopied("Copy failed"),
    );
  return (
    <div className={title ? "denied whole" : "denied"}>
      {title && <h3>{title}</h3>}
      <p id={reasonId}>{denial.reason}</p>
      <code>{denial.command}</code>
      <div className="denied-bar">
        <Button size="sm" onClick={() => copy(denial.command, "Command")}>
          Copy command
        </Button>
        <Button size="sm" onClick={() => copy(denial.request, "Access request")}>
          Copy access request
        </Button>
        <span className="faint" role="status">
          {copied}
        </span>
      </div>
    </div>
  );
}
