import { useState, type FormEvent } from "react";
import { Button } from "../../atoms/Button/Button";
import "./PasteKubeconfig.css";

type Props = {
  /** The contexts the text adds; rejects with why it is not a kubeconfig. */
  onCheck: (text: string) => Promise<string[]>;
  /** Saves the text as a new kubeconfig file and adds its contexts. */
  onAdd: (text: string) => Promise<void>;
  onCancel: () => void;
};

/** A kubeconfig pasted as text, checked first, then saved only once the user confirms the contexts it adds. */
export function PasteKubeconfig({ onCheck, onAdd, onCancel }: Props) {
  const [text, setText] = useState("");
  const [contexts, setContexts] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = (call: Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    call.catch((reason) => setError(String(reason))).finally(() => setBusy(false));
  };
  const check = (e: FormEvent) => {
    e.preventDefault();
    run(onCheck(text).then(setContexts));
  };

  return (
    <form className="paste-kc" aria-label="Paste a kubeconfig" onSubmit={check}>
      <textarea
        className="input"
        rows={10}
        spellCheck={false}
        aria-label="Kubeconfig"
        placeholder="apiVersion: v1&#10;kind: Config&#10;..."
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setContexts(undefined);
        }}
      />
      {error && (
        <p className="paste-kc-error" role="alert">
          {error}
        </p>
      )}
      {contexts ? (
        <>
          <p role="status">
            Adds {contexts.length === 1 ? "the context" : `${contexts.length} contexts:`} {contexts.join(", ")}. Binnacle saves it as a new file in its config
            directory, readable by you only, and does not change ~/.kube/config.
          </p>
          <div className="paste-kc-bar">
            <Button variant="primary" loading={busy} onClick={() => run(onAdd(text))}>
              Save and add
            </Button>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="paste-kc-bar">
          <Button type="submit" loading={busy} disabled={!text.trim()}>
            Check
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}
