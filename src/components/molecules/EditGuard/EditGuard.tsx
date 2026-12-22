import { useState } from "react";
import type { Ref } from "../../organisms/ResourceDetail/summary";
import type { Guard } from "../../../provenance";
import { Button } from "../../atoms/Button/Button";
import { ExternalLink } from "../../atoms/ExternalLink/ExternalLink";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./EditGuard.css";

type Props = {
  guard: Guard;
  /** Absent, the guard only warns, such as in a dialog. */
  onOpen?: (ref: Ref) => void;
  /** Copies the change as a patch, to make it where the object comes from; absent until there is a change to copy. */
  onCopyPatch?: () => Promise<void>;
};

/** Warns that a change to a managed object gets overwritten, and opens the object or the Git folder to change instead. */
export function EditGuard({ guard, onOpen, onCopyPatch }: Props) {
  const { headline, text, link, git } = guard;
  const [copied, setCopied] = useState<string>();
  const copy = () =>
    onCopyPatch!().then(
      () => setCopied("Copied the patch"),
      () => setCopied("Copy failed"),
    );
  return (
    <div className="guard" role="note" aria-label="Managed object">
      <StatusIcon status="pend" />
      <div>
        <strong>{headline}</strong>
        <p>{text}</p>
        {(((link || git) && onOpen) || onCopyPatch) && (
          <div className="acts">
            {link && onOpen && (
              <Button size="sm" variant="primary" onClick={() => onOpen(link.ref)}>
                {link.label}
              </Button>
            )}
            {git && onOpen && (
              <ExternalLink className="btn sm" href={git.url} title={git.url}>
                Open the folder on {git.host}
              </ExternalLink>
            )}
            {onCopyPatch && (
              <Button size="sm" onClick={copy}>
                Copy the patch
              </Button>
            )}
            <span className="faint" role="status">
              {copied}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
