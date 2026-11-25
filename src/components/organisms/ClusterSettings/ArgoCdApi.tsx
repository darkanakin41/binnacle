import { useId, useState, type FormEvent } from "react";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { failed, type Outcome } from "./MetricsSource";
import { Row } from "./Row";

type Props = {
  /** Absent means no Argo CD API: Applications show no Diff and History tabs. */
  url?: string;
  onChange: (url?: string) => void;
  /** Keeps the token in the OS keychain; an empty one removes it. */
  onSaveToken: (token: string) => Promise<void>;
  /** Calls the API at the saved URL with the saved token: the account name, or why it failed. */
  onTest: () => Promise<string>;
};

/** Settings > Clusters > Argo CD API: where the diff, history and rollback of Applications come from. */
export function ArgoCdApi({ url, onChange, onSaveToken, onTest }: Props) {
  const id = useId();
  const [token, setToken] = useState("");
  const [saved, setSaved] = useState<Outcome>();
  const [tested, setTested] = useState<Outcome>();

  const test = () => {
    setTested({ busy: true });
    onTest().then(
      (account) => setTested({ text: `Connected as ${account}` }),
      (reason) => setTested(failed(reason)),
    );
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    setSaved({ busy: true });
    onSaveToken(token).then(
      () => {
        setSaved({ text: token ? "Saved in the OS keychain" : "Removed from the OS keychain" });
        setToken("");
      },
      (reason) => setSaved(failed(reason)),
    );
  };

  return (
    <section className="csec" aria-labelledby={`${id}-argocd`}>
      <h3 id={`${id}-argocd`}>Argo CD API</h3>
      <div className="fcard">
        <p className="callout">
          The diff, history and rollback of Applications go through the Argo CD API, so Argo CD projects and roles apply. The URL needs https, unless it is on this
          computer, as through a port-forward.
        </p>
        <Row label="API URL" htmlFor={`${id}-url`}>
          <Input id={`${id}-url`} className="wide" value={url ?? ""} placeholder="https://argocd.example.com" onChange={(e) => onChange(e.target.value.trim() || undefined)} />
        </Row>
        <Row label="API token" hint="Kept in the OS keychain, never in the settings file">
          <form className="rule-form" onSubmit={save} aria-label="Save the Argo CD token">
            <Input type="password" aria-label="Argo CD token" value={token} placeholder="Type to replace the saved one" autoComplete="off" onChange={(e) => setToken(e.target.value)} />
            <Button size="sm" type="submit" loading={saved?.busy}>
              {token ? "Save" : "Remove"}
            </Button>
          </form>
          {saved?.text && <span className="faint">{saved.text}</span>}
          {saved?.error && <p role="alert">{saved.error}</p>}
        </Row>
        <Row label="Test" hint="Calls the API at the saved URL with the saved token">
          <Button size="sm" loading={tested?.busy} disabled={!url} onClick={test}>
            Test
          </Button>
          {tested?.text && <span role="status">{tested.text}</span>}
          {tested?.error && <p role="alert">{tested.error}</p>}
        </Row>
      </div>
    </section>
  );
}
