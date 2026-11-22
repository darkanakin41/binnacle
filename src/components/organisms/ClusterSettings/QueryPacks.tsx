import { useId, useState, type FormEvent } from "react";
import type { Answer, Probe, Variables } from "../../../metrics";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { failed, type Outcome } from "./MetricsSource";
import { Row } from "./Row";

type Props = {
  /** The pack the user chose; absent means the one whose metric names the source has. */
  pack?: string;
  /** The user's PromQL per panel, in place of the pack's. */
  overrides: Record<string, string>;
  onChange: (pack: string | undefined, overrides: Record<string, string>) => void;
  onProbe: () => Promise<Probe[]>;
  onTest: (query: string, variables: Variables) => Promise<Answer>;
};

const VARIABLES = ["namespace", "pod", "node", "hpa", "window", "step"] as const;
const PREVIEW_ROWS = 20;

const series = (labels: Record<string, string>) =>
  `{${Object.entries(labels)
    .map(([name, value]) => `${name}="${value}"`)
    .join(", ")}}`;

/** Settings > Clusters > Query pack: the PromQL of each metrics panel, which the user can override, test and preview. */
export function QueryPacks({ pack, overrides, onChange, onProbe, onTest }: Props) {
  const id = useId();
  const [probes, setProbes] = useState<Probe[]>();
  const [probing, setProbing] = useState<Outcome>();
  const [editing, setEditing] = useState<string>();
  const [variables, setVariables] = useState<Variables>({ window: "5m", step: "1m" });
  const [tested, setTested] = useState<Outcome & { answer?: Answer }>();

  const probe = () => {
    setProbing({ busy: true });
    onProbe().then(
      (found) => {
        setProbes(found);
        setProbing(undefined);
      },
      (reason) => setProbing(failed(reason)),
    );
  };

  const chosen = probes?.find((found) => found.id === pack) ?? probes?.[0];
  const query = chosen?.queries.find(({ panel }) => panel === editing);
  const text = query ? (overrides[query.panel] ?? query.promql) : "";

  const override = (panel: string, promql?: string) => {
    const others = Object.fromEntries(Object.entries(overrides).filter(([other]) => other !== panel));
    onChange(pack, promql === undefined ? others : { ...others, [panel]: promql });
  };

  const test = (e: FormEvent) => {
    e.preventDefault();
    const started = performance.now();
    setTested({ busy: true });
    onTest(text, variables).then(
      (answer) => setTested({ answer, text: `${answer.series} series, ${Math.round(performance.now() - started)} ms` }),
      (reason) => setTested(failed(reason)),
    );
  };

  return (
    <section className="csec" aria-labelledby={`${id}-packs`}>
      <h3 id={`${id}-packs`}>Query pack</h3>
      <div className="fcard">
        <p className="callout">
          Each metrics panel runs a PromQL template with the variables $namespace, $pod, $node, $hpa, $window and $step. The pack is the one whose metric names the source
          has; any query can be overridden.
        </p>
        <Row label="Metric names" hint="Which pack's metric names the source has">
          <Button size="sm" loading={probing?.busy} onClick={probe}>
            {probes ? "Check again" : "Check metric names"}
          </Button>
          {probing?.error && <p role="alert">{probing.error}</p>}
        </Row>
        {probes && chosen && (
          <>
            <Row label="Query pack" htmlFor={`${id}-pack`}>
              <select id={`${id}-pack`} value={pack ?? ""} onChange={(e) => onChange(e.target.value || undefined, overrides)}>
                <option value="">Auto: {probes[0].name}</option>
                {probes.map((found) => (
                  <option key={found.id} value={found.id}>
                    {found.name}, {found.found} of {found.total} metric names found
                  </option>
                ))}
              </select>
            </Row>
            <table className="rules" aria-label="Queries">
              <thead>
                <tr>
                  <th scope="col">Panel</th>
                  <th scope="col">PromQL</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {chosen.queries.map(({ panel, label, promql, missing }) => (
                  <tr key={panel}>
                    <td>{label}</td>
                    <td className="mono">{overrides[panel] ?? promql}</td>
                    <td>
                      {overrides[panel] !== undefined ? "Overridden" : missing.length > 0 ? `Not found: ${missing.join(", ")}` : "Found"}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditing(panel);
                          setTested(undefined);
                        }}
                        aria-label={`Edit ${label}`}
                      >
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {query && (
          <form className="query-editor" onSubmit={test} aria-label={`Edit ${query.label}`}>
            <label htmlFor={`${id}-promql`}>{overrides[query.panel] === undefined ? `${query.label}, from the pack` : `${query.label}, your override`}</label>
            <textarea
              id={`${id}-promql`}
              className="input"
              rows={3}
              spellCheck={false}
              value={text}
              onChange={(e) => override(query.panel, e.target.value === query.promql ? undefined : e.target.value)}
            />
            <div className="rule-form">
              {VARIABLES.map((name) => (
                <Input
                  key={name}
                  className="short"
                  aria-label={`$${name}`}
                  placeholder={`$${name}`}
                  value={variables[name] ?? ""}
                  onChange={(e) => setVariables({ ...variables, [name]: e.target.value.trim() })}
                />
              ))}
              <Button size="sm" type="submit" loading={tested?.busy} disabled={!text.trim()}>
                Test
              </Button>
              {overrides[query.panel] !== undefined && (
                <Button size="sm" variant="ghost" onClick={() => override(query.panel)}>
                  Reset to pack
                </Button>
              )}
            </div>
            {tested?.text && <span role="status">{tested.text}</span>}
            {tested?.error && <p role="alert">{tested.error}</p>}
            {tested?.answer && tested.answer.rows.length > 0 && (
              <table className="rules" aria-label="Preview">
                <thead>
                  <tr>
                    <th scope="col">Series</th>
                    <th scope="col">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {tested.answer.rows.slice(0, PREVIEW_ROWS).map((row, i) => (
                    <tr key={i}>
                      <td className="mono">{series(row.labels)}</td>
                      <td className="mono">{row.value}</td>
                    </tr>
                  ))}
                  {tested.answer.rows.length > PREVIEW_ROWS && (
                    <tr>
                      <td colSpan={2} className="faint">
                        and {tested.answer.rows.length - PREVIEW_ROWS} more
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
