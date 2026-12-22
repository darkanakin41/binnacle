import { useState, type FormEvent } from "react";
import { Button } from "../../atoms/Button/Button";
import { ReviewKubeconfig, type KubeconfigReview } from "../ReviewKubeconfig/ReviewKubeconfig";
import "./PasteKubeconfig.css";

type Props = {
  /** What the text adds; rejects with why it is not a kubeconfig. */
  onCheck: (text: string) => Promise<KubeconfigReview>;
  /** Saves the text as a new kubeconfig file and adds its contexts. */
  onAdd: (text: string) => Promise<void>;
  onCancel: () => void;
};

/** A kubeconfig pasted as text, checked first, then saved only once the user confirms what it adds. */
export function PasteKubeconfig({ onCheck, onAdd, onCancel }: Props) {
  const [text, setText] = useState("");
  const [review, setReview] = useState<KubeconfigReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const check = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    onCheck(text)
      .then(setReview, (reason) => setError(String(reason)))
      .finally(() => setBusy(false));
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
          setReview(undefined);
        }}
      />
      {error && (
        <p className="paste-kc-error" role="alert">
          {error}
        </p>
      )}
      {review ? (
        <ReviewKubeconfig
          review={review}
          note="Binnacle saves it as a new file in its config directory, readable by you only, and does not change ~/.kube/config."
          confirm="Save and add"
          onConfirm={() => onAdd(text)}
          onCancel={onCancel}
        />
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
