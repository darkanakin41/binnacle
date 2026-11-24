import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./PermissionSummary.css";

/** What `permission_summary` answers: a line per common task, and whether the review listed every rule. */
export type Summary = { permissions: { what: string; verbs: string; allowed: boolean }[]; incomplete: boolean };

type Props = {
  namespace: string;
  summary: Summary;
  /** Opens the namespace picker of the context bar. */
  onSwitchNamespace: () => void;
};

/** What the user can do in a namespace, from the rules review, beside a kind they may not list there. */
export function PermissionSummary({ namespace, summary, onSwitchNamespace }: Props) {
  const title = `What you can do in ${namespace}`;
  return (
    <section className="permsum" aria-label={title}>
      <div className="permsum-head">
        <h3>{title}</h3>
        <Button size="sm" onClick={onSwitchNamespace}>
          Switch namespace
        </Button>
      </div>
      <table>
        <tbody>
          {summary.permissions.map(({ what, verbs, allowed }) => (
            <tr key={what}>
              <th scope="row">{what}</th>
              <td className="permsum-verbs">{verbs}</td>
              <td>
                <StatusIcon status={allowed ? "ok" : "fail"} small /> {allowed ? "Allowed" : "Not allowed"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {summary.incomplete && <p className="faint">The cluster's authorizer does not list all its rules, so you may be allowed more than this shows.</p>}
    </section>
  );
}
