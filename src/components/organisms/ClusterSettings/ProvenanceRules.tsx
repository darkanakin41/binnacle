import { Fragment, useId, useState, type FormEvent } from "react";
import { provenanceRows, type Provenance, type Rule } from "../../../provenance";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { ManagedBy } from "../../molecules/ManagedBy/ManagedBy";

/** The object a rule test reads: `group` is empty for the core API, `namespace` for a cluster-scoped kind. */
export type TestTarget = { group: string; kind: string; namespace: string; name: string };

type Props = {
  /** The editable rules, which run first. */
  rules: Rule[];
  onChange: (rules: Rule[]) => void;
  /** Where the editable rules come from, such as Global in Settings > General. */
  source?: string;
  /** The global rules a cluster inherits, shown read-only after its own. */
  global?: Rule[];
  builtIn: Rule[];
  /** Evaluates the saved rules against one object of the cluster; no test without it. */
  onTest?: (target: TestTarget) => Promise<Provenance>;
  /** Shows only the heading until opened. */
  folded?: boolean;
};

const LAYERS = { managed: "Managed by", deployed: "Deployed by" };
const CONFIDENCE = { high: "High", med: "Medium", low: "Low" };
const EMPTY: Rule = { layer: "deployed", field: "label", key: "", shows: "" };

const match = ({ field, key, value }: Rule) => `${field} ${key}${value === undefined ? "" : `=${value}`}`;

/** Settings > Clusters > Provenance rules: the built-in rules read-only, the custom ones editable, and a test. */
export function ProvenanceRules({ rules, onChange, source = "Custom", global = [], builtIn, onTest, folded }: Props) {
  const id = useId();
  const [draft, setDraft] = useState(EMPTY);
  const [kind, setKind] = useState("");
  const [object, setObject] = useState("");
  const [tested, setTested] = useState<{ provenance?: Provenance; error?: string; busy?: boolean }>();

  const add = (e: FormEvent) => {
    e.preventDefault();
    const value = draft.value?.trim();
    onChange([...rules, { ...draft, key: draft.key.trim(), shows: draft.shows.trim(), value: value || undefined }]);
    setDraft(EMPTY);
  };

  const test = (e: FormEvent) => {
    e.preventDefault();
    if (!onTest) return;
    const slash = kind.lastIndexOf("/");
    const at = object.indexOf("/");
    const target = {
      group: slash < 0 ? "" : kind.slice(0, slash).trim(),
      kind: kind.slice(slash + 1).trim(),
      namespace: at < 0 ? "" : object.slice(0, at).trim(),
      name: object.slice(at + 1).trim(),
    };
    setTested({ busy: true });
    onTest(target).then(
      (provenance) => setTested({ provenance }),
      (reason: { message?: string }) => setTested({ error: reason.message ?? String(reason) }),
    );
  };

  const row = (rule: Rule, source: string, remove?: () => void) => (
    <tr key={`${source}:${match(rule)}:${rule.shows}`}>
      <td className="mono">{match(rule)}</td>
      <td>
        {rule.shows}
        {rule.value === undefined && <span className="faint"> {"{value}"}</span>}
      </td>
      <td>{LAYERS[rule.layer]}</td>
      <td>{CONFIDENCE[rule.confidence ?? "med"]}</td>
      <td>
        {source}
        {remove && (
          <Button size="sm" variant="ghost" onClick={remove} aria-label={`Remove rule ${match(rule)}`}>
            Remove
          </Button>
        )}
      </td>
    </tr>
  );

  const heading = <h3 id={`${id}-provenance`}>Provenance rules</h3>;
  const Fold = folded ? "details" : Fragment;

  return (
    <section className="csec" aria-labelledby={`${id}-provenance`}>
      <Fold>
        {folded ? <summary>{heading}</summary> : heading}
        <div className="fcard">
          <p className="callout">
            How Binnacle decides what manages and what deployed a resource. Rules run top to bottom; the first match per layer wins. Lists opened before a change keep
            the rules they opened with.
          </p>
          <table className="rules">
            <thead>
              <tr>
                <th scope="col">Match</th>
                <th scope="col">Shows as</th>
                <th scope="col">Layer</th>
                <th scope="col">Confidence</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="mono">ownerReferences[controller=true]</td>
                <td>owner kind and name</td>
                <td>Managed by</td>
                <td>High</td>
                <td>Built-in</td>
              </tr>
              {rules.map((rule, i) => row(rule, source, () => onChange(rules.filter((_, other) => other !== i))))}
              {global.map((rule) => row(rule, "Global"))}
              {builtIn.map((rule) => row(rule, "Built-in"))}
              <tr>
                <td className="mono">managedFields[*].manager</td>
                <td>Last written by {"{manager}"}</td>
                <td>Fallback</td>
                <td>Low</td>
                <td>Built-in</td>
              </tr>
            </tbody>
          </table>

          <form className="rule-form" onSubmit={add} aria-label="Add rule">
            <select aria-label="Layer" value={draft.layer} onChange={(e) => setDraft({ ...draft, layer: e.target.value as Rule["layer"] })}>
              <option value="deployed">Deployed by</option>
              <option value="managed">Managed by</option>
            </select>
            <select aria-label="Field" value={draft.field} onChange={(e) => setDraft({ ...draft, field: e.target.value as Rule["field"] })}>
              <option value="label">Label</option>
              <option value="annotation">Annotation</option>
            </select>
            <Input aria-label="Key" placeholder="app.kubernetes.io/managed-by" value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} />
            <Input aria-label="Value" placeholder="Any value, which names the owner" value={draft.value ?? ""} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
            <Input aria-label="Shows as" placeholder="Ansible" value={draft.shows} onChange={(e) => setDraft({ ...draft, shows: e.target.value })} />
            <Button size="sm" type="submit" disabled={!draft.key.trim() || !draft.shows.trim()}>
              Add rule
            </Button>
          </form>

          {onTest && (
            <form className="rule-form" onSubmit={test} aria-label="Test against a resource">
              <Input aria-label="Kind to test" placeholder="Secret or apps/Deployment" value={kind} onChange={(e) => setKind(e.target.value)} />
              <Input aria-label="Object to test" placeholder="namespace/name" value={object} onChange={(e) => setObject(e.target.value)} />
              <Button size="sm" type="submit" loading={tested?.busy} disabled={!kind.trim() || !object.trim()}>
                Test
              </Button>
            </form>
          )}
          {/* shortcut: shows the winning rule per layer only, not the lower-priority rules that also matched. */}
          {tested?.provenance && <ManagedBy rows={provenanceRows(tested.provenance).map((row) => ({ ...row, plain: true }))} onOpen={() => {}} />}
          {tested?.error && <p role="alert">{tested.error}</p>}
        </div>
      </Fold>
    </section>
  );
}
