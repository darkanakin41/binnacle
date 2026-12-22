import { concernActions, type Concern, type ConcernAction, type ConcernView } from "../../../overview";
import { STATUS } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./ClusterOverview.css";

type Props = {
  concern: Concern;
  /** Named by the actions where several clusters show, as each may hold an object of the same name. */
  cluster?: string;
  onOpen: (resource: ConcernAction["resource"], view: ConcernView) => void;
};

/** What needs attention, why, and its next actions. */
export function ConcernRow({ concern, cluster, onOpen }: Props) {
  return (
    <li className="ov-row">
      <StatusIcon status={concern.status} label={STATUS[concern.status].label} />
      <div className="ov-what">
        <span>
          <b>{concern.title}</b> <span className="ov-obj">{concern.namespace}</span>
          {concern.fromMetrics && <span className="ov-tag">from metrics</span>}
        </span>
        {concern.cause && <span className="ov-cause">{concern.cause}</span>}
        {concern.next && <span className="ov-next">{concern.next}</span>}
        {concern.scope && <span className="ov-scope">{concern.scope}</span>}
      </div>
      <div className="ov-acts">
        {concernActions(concern).map(({ label, view, resource }) => (
          <Button key={view} size="sm" aria-label={`${label}: ${resource.kind} ${resource.name}${cluster ? ` on ${cluster}` : ""}`} onClick={() => onOpen(resource, view)}>
            {label}
          </Button>
        ))}
      </div>
    </li>
  );
}

export const concernKey = ({ title, group, kind, namespace, name }: Concern) => `${title} ${group} ${kind} ${namespace} ${name}`;
