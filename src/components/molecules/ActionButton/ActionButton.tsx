import type { ComponentProps } from "react";
import type { Denial } from "../../../access";
import { Button } from "../../atoms/Button/Button";
import { LockIcon } from "../../atoms/LockIcon/LockIcon";

type Props = ComponentProps<typeof Button> & {
  /** From `useDenial`: undefined shows no button until the access review answers, null allows. */
  denied: Denial | null | undefined;
  /** The id the reason of the denial has in `DeniedActions`. */
  reasonId: string;
};

/** A button RBAC may deny: locked then, and described by why. */
export function ActionButton({ denied, reasonId, children, ...button }: Props) {
  if (denied === undefined) return null;
  return (
    <Button size="sm" {...button} disabled={!!denied || button.disabled} aria-describedby={denied ? reasonId : undefined}>
      {denied && <LockIcon />}
      {children}
    </Button>
  );
}
