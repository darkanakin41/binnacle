import { useId, useState } from "react";
import { MASK, secretTimeouts, useRevealed, type SecretAccess } from "../../../secrets";
import { Button } from "../../atoms/Button/Button";
import { DeniedActions } from "../../molecules/DeniedActions/DeniedActions";
import { Section } from "./Section";

type Props = {
  /** The keys of the Secret; Rust sends each value masked. */
  data?: Record<string, string>;
  type?: string;
  /** Absent, the values stay masked. */
  access?: SecretAccess;
};

/** The keys of a Secret, each value masked until the user reveals it, for a while, or copies it. */
export function SecretData({ data = {}, type, access }: Props) {
  const { values, show, hide } = useRevealed();
  const [status, setStatus] = useState<string>();
  const reasonId = useId();
  const keys = Object.keys(data).sort();
  const denied = access?.denied;
  // Pending while the access review runs.
  const disabled = !access || denied !== null;

  const reveal = (key: string) =>
    access!.reveal(key).then(
      (value) => {
        setStatus(undefined);
        show(key, value);
      },
      (reason: { message: string }) => setStatus(reason.message),
    );
  const copy = (key: string) =>
    access!.copy(key).then(
      () => setStatus(`Copied ${key}. The clipboard clears in ${Math.round(secretTimeouts().clipboardMs / 1000)} s.`),
      (reason: { message: string }) => setStatus(reason.message),
    );

  return (
    <Section title="Data">
      <dl className="kv secret-data">
        {type && (
          <div className="kv-row">
            <dt>Type</dt>
            <dd>{type}</dd>
          </div>
        )}
        {keys.map((key) => {
          const revealed = values[key] !== undefined;
          return (
            <div key={key} className="kv-row">
              <dt title={key}>{key}</dt>
              <dd>
                <code className="secret-value">{revealed ? values[key] : MASK}</code>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${revealed ? "Hide" : "Reveal"} ${key}`}
                  disabled={disabled}
                  aria-describedby={denied ? reasonId : undefined}
                  onClick={() => (revealed ? hide(key) : reveal(key))}
                >
                  {revealed ? "Hide" : "Reveal"}
                </Button>
                <Button size="sm" variant="ghost" aria-label={`Copy ${key}`} disabled={disabled} aria-describedby={denied ? reasonId : undefined} onClick={() => copy(key)}>
                  Copy
                </Button>
              </dd>
            </div>
          );
        })}
      </dl>
      {keys.length === 0 && <p className="faint">No keys.</p>}
      <p className="faint" role="status">
        {status}
      </p>
      {denied && <DeniedActions denied={[{ label: "Reveal and Copy", denial: denied, reasonId }]} />}
    </Section>
  );
}
