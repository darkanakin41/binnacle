import type { Ref } from "../../organisms/ResourceDetail/summary";
import type { Guard } from "../../../provenance";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./EditGuard.css";

/** Warns that a change to a managed object gets overwritten, and opens the object to change instead. */
export function EditGuard({ guard, onOpen }: { guard: Guard; onOpen: (ref: Ref) => void }) {
  const { headline, text, link } = guard;
  return (
    <div className="guard" role="note" aria-label="Managed object">
      <StatusIcon status="pend" />
      <div>
        <strong>{headline}</strong>
        <p>{text}</p>
        {link && (
          <Button size="sm" variant="primary" onClick={() => onOpen(link.ref)}>
            {link.label}
          </Button>
        )}
      </div>
    </div>
  );
}
