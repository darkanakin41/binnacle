import { useId, useState, type FormEvent } from "react";
import type { Answer, Detection, HistorySource } from "../../../metrics";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { Row } from "./Row";

type Props = {
  /** Absent means no PromQL source. */
  source?: HistorySource;
  onChange: (source?: HistorySource) => void;
  onDetect: () => Promise<Detection>;
  onTest: (source: HistorySource, query: string) => Promise<Answer>;
  /** Keeps the token or password of a URL source in the OS keychain; an empty one removes it. */
  onSaveSecret: (secret: string) => Promise<void>;
};

const KINDS: { value: HistorySource["via"] | "none"; label: string }[] = [
  { value: "service", label: "Through the API server" },
  { value: "url", label: "Direct URL" },
  { value: "none", label: "None" },
];

const AUTHS: { value: (HistorySource & { via: "url" })["auth"]; label: string }[] = [
  { value: "none", label: "None" },
  { value: "bearer", label: "Bearer" },
  { value: "basic", label: "Basic" },
];

const NEW = {
  service: { via: "service", namespace: "", name: "", port: 9090, path: "" },
  url: { via: "url", url: "", auth: "none" },
} as const;

const describe = (source: HistorySource) =>
  source.via === "service" ? `${source.namespace}/${source.name}:${source.port}${source.path}` : source.url;

export type Outcome = { busy?: boolean; text?: string; error?: string };
export const failed = (reason: { message?: string }) => ({ error: reason.message ?? String(reason) });

/** Settings > Clusters > Metrics: detects the PromQL sources of the cluster, which the user confirms or sets by hand. */
export function MetricsSource({ source, onChange, onDetect, onTest, onSaveSecret }: Props) {
  const id = useId();
  const [detection, setDetection] = useState<Detection>();
  const [detecting, setDetecting] = useState<Outcome>();
  const [query, setQuery] = useState("up");
  const [tested, setTested] = useState<Outcome>();
  const [secret, setSecret] = useState("");
  const [saved, setSaved] = useState<Outcome>();

  const detect = () => {
    setDetecting({ busy: true });
    onDetect().then(
      (found) => {
        setDetection(found);
        setDetecting(undefined);
      },
      (reason) => setDetecting(failed(reason)),
    );
  };

  const test = (e: FormEvent) => {
    e.preventDefault();
    if (!source) return;
    const started = performance.now();
    setTested({ busy: true });
    onTest(source, query).then(
      ({ series }) => setTested({ text: `${series} series, ${Math.round(performance.now() - started)} ms` }),
      (reason) => setTested(failed(reason)),
    );
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    setSaved({ busy: true });
    onSaveSecret(secret).then(
      () => {
        setSaved({ text: secret ? "Saved in the OS keychain" : "Removed from the OS keychain" });
        setSecret("");
      },
      (reason) => setSaved(failed(reason)),
    );
  };

  const set = (change: Partial<HistorySource>) => onChange({ ...source, ...change } as HistorySource);
  const api = detection?.metricsApi;

  return (
    <section className="csec" aria-labelledby={`${id}-metrics`}>
      <h3 id={`${id}-metrics`}>Metrics</h3>
      <div className="fcard">
        <p className="callout">Live values come from the metrics API. History comes from a PromQL source: Binnacle looks for one, you confirm it.</p>
        <Row label="Detection" hint="Services named like a PromQL backend, asked for their buildinfo">
          <Button size="sm" loading={detecting?.busy} onClick={detect}>
            {detection ? "Detect again" : "Detect sources"}
          </Button>
          {detecting?.error && <p role="alert">{detecting.error}</p>}
        </Row>
        {detection && (
          <table className="rules" aria-label="Found on this cluster">
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Service</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>metrics.k8s.io</td>
                <td className="mono">{api ? (api.service ?? "Served by the API server") : "No APIService"}</td>
                <td>{api ? (api.available ? "Available" : "Not available") : "Live values need metrics-server or the kubelet stats"}</td>
              </tr>
              {detection.candidates.map((candidate) => (
                <tr key={describe(candidate.source)}>
                  <td>
                    {candidate.product} {candidate.version && <span className="faint">{candidate.version}</span>}
                  </td>
                  <td className="mono">{describe(candidate.source)}</td>
                  <td>
                    {candidate.version ? "Answered" : candidate.error}
                    {candidate.version && (
                      <Button size="sm" variant="ghost" onClick={() => onChange(candidate.source)} aria-label={`Use ${describe(candidate.source)}`}>
                        Use
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {detection.candidates.length === 0 && (
                <tr>
                  <td>PromQL</td>
                  <td colSpan={2}>No Service named like Prometheus, Thanos, VictoriaMetrics, Mimir or Cortex. Set the source by hand.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
        <Row label="History source">
          <Segmented label="History source" options={KINDS} value={source?.via ?? "none"} onChange={(via) => onChange(via === "none" ? undefined : NEW[via])} />
        </Row>
        {source?.via === "service" && (
          <>
            <p className="callout">Uses your kubeconfig credentials and RBAC: it needs get on services/proxy in the namespace. No password is stored.</p>
            <Row label="Namespace" htmlFor={`${id}-namespace`}>
              <Input id={`${id}-namespace`} className="wide" value={source.namespace} placeholder="monitoring" onChange={(e) => set({ namespace: e.target.value.trim() })} />
            </Row>
            <Row label="Service" htmlFor={`${id}-service`}>
              <Input id={`${id}-service`} className="wide" value={source.name} placeholder="prometheus-operated" onChange={(e) => set({ name: e.target.value.trim() })} />
            </Row>
            <Row label="Port" htmlFor={`${id}-port`}>
              <Input id={`${id}-port`} className="short" type="number" min={1} max={65535} value={source.port} onChange={(e) => set({ port: Number(e.target.value) })} />
            </Row>
            <Row label="Path" hint="Where the backend serves the Prometheus API" htmlFor={`${id}-path`}>
              <Input id={`${id}-path`} className="wide" value={source.path} placeholder="/select/0/prometheus for vmselect" onChange={(e) => set({ path: e.target.value.trim() })} />
            </Row>
          </>
        )}
        {source?.via === "url" && (
          <>
            <Row label="URL" htmlFor={`${id}-url`}>
              <Input id={`${id}-url`} className="wide" value={source.url} placeholder="https://prometheus.example.com" onChange={(e) => set({ url: e.target.value.trim() })} />
            </Row>
            <Row label="Auth">
              <Segmented label="Auth" options={AUTHS} value={source.auth} onChange={(auth) => set({ auth })} />
            </Row>
            {source.auth === "basic" && (
              <Row label="Username" htmlFor={`${id}-username`}>
                <Input id={`${id}-username`} className="wide" value={source.username ?? ""} onChange={(e) => set({ username: e.target.value })} />
              </Row>
            )}
            {source.auth !== "none" && (
              <Row label={source.auth === "bearer" ? "Token" : "Password"} hint="Kept in the OS keychain, never in the settings file">
                <form className="rule-form" onSubmit={save} aria-label="Save the secret">
                  <Input
                    type="password"
                    aria-label={source.auth === "bearer" ? "Token" : "Password"}
                    value={secret}
                    placeholder="Type to replace the saved one"
                    autoComplete="off"
                    onChange={(e) => setSecret(e.target.value)}
                  />
                  <Button size="sm" type="submit" loading={saved?.busy}>
                    {secret ? "Save" : "Remove"}
                  </Button>
                </form>
                {saved?.text && <span className="faint">{saved.text}</span>}
                {saved?.error && <p role="alert">{saved.error}</p>}
              </Row>
            )}
          </>
        )}
        {source && (
          <Row label="Test query" htmlFor={`${id}-query`}>
            <form className="rule-form" onSubmit={test} aria-label="Test the source">
              <Input id={`${id}-query`} className="wide mono" value={query} onChange={(e) => setQuery(e.target.value)} />
              <Button size="sm" type="submit" loading={tested?.busy} disabled={!query.trim()}>
                Test
              </Button>
            </form>
            {tested?.text && <span role="status">{tested.text}</span>}
            {tested?.error && <p role="alert">{tested.error}</p>}
          </Row>
        )}
      </div>
    </section>
  );
}
