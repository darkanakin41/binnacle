import { useState } from "react";
import type { Denial } from "../../../access";
import { Button } from "../../atoms/Button/Button";
import "./AccessDenied.css";

type Props = {
  denial: Denial;
  title: string;
};

/** In place of a view RBAC denies the user, such as a locked kind: why, the `kubectl auth can-i` command that checks it, and an access request to copy. */
export function AccessDenied({ denial, title }: Props) {
  const [copied, setCopied] = useState<string>();
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(`${what} copied`),
      () => setCopied("Copy failed"),
    );
  return (
    <div className="denied">
      <h3>{title}</h3>
      <p>{denial.reason}</p>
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
