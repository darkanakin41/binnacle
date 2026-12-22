import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import "./ConfirmDialog.css";

type Props = {
  open: boolean;
  title: string;
  /** Where the action lands, such as "Pod in apps on homelab". */
  where: ReactNode;
  /** The environment tag, such as PROD; empty shows none. */
  env: string;
  prod?: boolean;
  /** What the action does. */
  children: ReactNode;
  /** Absent once there is nothing left to confirm: only the way out stays. */
  confirmLabel?: string;
  /** Names the way out when "Cancel" does not say it, such as "Keep editing". */
  cancelLabel?: string;
  /** Starts on the way out, as production does, so a stray Enter does nothing. */
  focusCancel?: boolean;
  /** Primary for an action that destroys nothing, such as starting a port-forward. */
  confirmVariant?: "primary" | "danger";
  /** The name the user must type before the action is allowed. */
  typeToConfirm?: string;
  busy?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog(props: Props) {
  const { open, title, where, env, prod, children, confirmLabel, cancelLabel = "Cancel", focusCancel, confirmVariant = "danger", typeToConfirm, busy, error, onConfirm, onCancel } =
    props;
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState("");
  const id = useId();
  const allowed = typeToConfirm === undefined || typed === typeToConfirm;

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      setTyped("");
      d.showModal();
      // Production starts on Cancel so a stray Enter does nothing; elsewhere the action is one key away.
      (prod || focusCancel ? cancel : confirm).current?.focus();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open, prod, focusCancel]);

  // The button that had the focus is gone.
  useEffect(() => {
    if (open && !confirmLabel) cancel.current?.focus();
  }, [open, !confirmLabel]);

  return (
    <dialog
      ref={dialog}
      className={prod ? "dlg prod" : "dlg"}
      aria-labelledby={`${id}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (allowed && !busy && confirmLabel) onConfirm();
        }}
      >
        <h2 id={`${id}-title`}>{title}</h2>
        <p className="dlg-where">
          {where} {env && <span className={prod ? "env prod" : "env"}>{env}</span>}
        </p>
        <div className="dlg-what">{children}</div>
        {typeToConfirm !== undefined && (
          <>
            <label className="dlg-l" htmlFor={`${id}-name`}>
              Type <b className="mono">{typeToConfirm}</b> to confirm
            </label>
            <Input
              id={`${id}-name`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </>
        )}
        {error && (
          <p className="dlg-error" role="alert">
            {error}
          </p>
        )}
        <div className="dlg-acts">
          <Button ref={cancel} variant="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
          {confirmLabel && (
            <Button ref={confirm} type="submit" variant={confirmVariant} disabled={!allowed} loading={busy}>
              {confirmLabel}
            </Button>
          )}
        </div>
      </form>
    </dialog>
  );
}
