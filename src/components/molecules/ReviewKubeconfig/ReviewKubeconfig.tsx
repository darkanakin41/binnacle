import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../atoms/Button/Button";
import "./ReviewKubeconfig.css";

/** What adding a kubeconfig brings in: its contexts, and the full command line each of its users runs to sign in. */
export type KubeconfigReview = { contexts: string[]; commands: { user: string; command: string }[] };

type Props = {
  review: KubeconfigReview;
  /** What Binnacle does with the file. */
  note: string;
  confirm: string;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
};

/** The last look at a kubeconfig before it is added: a hostile one can run any command on the first connection. */
export function ReviewKubeconfig({ review: { contexts, commands }, note, confirm, onConfirm, onCancel }: Props) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // It replaces the button that opened it, so it takes the focus, which would otherwise be lost.
  useEffect(() => section.current?.focus(), []);

  const add = () => {
    setBusy(true);
    setError(undefined);
    onConfirm()
      .catch((reason) => setError(String(reason)))
      .finally(() => setBusy(false));
  };

  return (
    <section className="review-kc" aria-label="Review the kubeconfig" tabIndex={-1} ref={section}>
      <p role="status">
        Adds {contexts.length === 1 ? "the context" : `${contexts.length} contexts:`} {contexts.join(", ")}. {note}
      </p>
      {commands.length > 0 && (
        <div className="review-kc-commands">
          <p id={id}>
            <b>
              Connecting runs {commands.length === 1 ? "this command" : "these commands"} on your computer. Add the kubeconfig only if you trust{" "}
              {commands.length === 1 ? "it" : "them"}.
            </b>
          </p>
          <ul aria-labelledby={id}>
            {commands.map(({ user, command }, index) => (
              <li key={index}>
                <span className="faint">User {user}</span>
                <code>{command}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="review-kc-error" role="alert">
          {error}
        </p>
      )}
      <div className="review-kc-bar">
        <Button variant="primary" loading={busy} onClick={add}>
          {confirm}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
