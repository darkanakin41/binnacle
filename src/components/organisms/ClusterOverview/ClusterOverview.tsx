import type { ReactNode } from "react";
import { formatCpu, formatMemory } from "../../../metrics";
import { concernActions, type Capacity, type ConcernAction, type ConcernView, type Heavy, type Overview } from "../../../overview";
import { STATUS } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { CapacityBar } from "../../molecules/CapacityBar/CapacityBar";
import "./ClusterOverview.css";

type Props = {
  /** The cluster's display name. */
  cluster: string;
  /** Every connected cluster at a glance, above the overview of this one. */
  strip?: ReactNode;
  overview: Overview;
  /** Why some warnings could not be read, such as the CPU throttling without a PromQL source. */
  notes?: string[];
  /** The firing alerts, above the use; absent without a PromQL source. */
  alerts?: ReactNode;
  refreshing?: boolean;
  onRefresh: () => void;
  /** Opens the object of a concern, or its pod, at a tab of its detail. */
  onOpen: (resource: ConcernAction["resource"], view: ConcernView) => void;
};

const CHECKED = "pods, workloads, nodes, PVCs, jobs, HPAs, certificates and Argo CD apps";

/** The overview of a cluster, health first: what needs attention and why, then the use against capacity. */
export function ClusterOverview({ cluster, strip, overview, notes = [], alerts, refreshing, onRefresh, onOpen }: Props) {
  const { concerns, healthy, failures } = overview;
  const warnings = concerns.filter(({ fromMetrics }) => fromMetrics).length;
  const unhealthy = concerns.length - warnings;
  return (
    <div className="overview" data-region="list" tabIndex={0}>
      {strip}
      <div className="ov-head">
        <h1>
          Overview <span className="faint">{cluster}</span>
        </h1>
        <span className="faint">Checks {CHECKED}</span>
        <Button size="sm" loading={refreshing} onClick={onRefresh}>
          Refresh
        </Button>
      </div>
      <div className="ov-health">
        <section className="ov-attn" aria-labelledby="ov-attn-title">
          <div className="ov-attn-head">
            <StatusIcon status={concerns[0]?.status ?? (failures.length > 0 ? "unk" : "ok")} />
            <h2 id="ov-attn-title">{concerns.length === 0 ? (failures.length > 0 ? "Nothing found, but some checks failed" : "Nothing needs attention") : `${concerns.length} ${concerns.length === 1 ? "thing needs" : "things need"} attention`}</h2>
            {concerns.length > 0 && (
              <span className="faint">
                {unhealthy} unhealthy and {warnings} metric {warnings === 1 ? "warning" : "warnings"} &middot; worst first
              </span>
            )}
          </div>
          <ul aria-label="Needs attention">
            {concerns.map((concern) => (
              <li key={`${concern.title} ${concern.group} ${concern.kind} ${concern.namespace} ${concern.name}`} className="ov-row">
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
                    <Button key={view} size="sm" aria-label={`${label}: ${resource.kind} ${resource.name}`} onClick={() => onOpen(resource, view)}>
                      {label}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <p className="ov-row ov-rest">
            <StatusIcon status="ok" />
            <span>
              {failures.length > 0 ? "What was checked is healthy" : concerns.length === 0 ? "Everything is healthy" : "Everything else is healthy"}: {healthy}{" "}
              {healthy === 1 ? "object" : "objects"}
              {failures.length > 0 ? "." : " checked."}
            </span>
          </p>
          {notes.map((note) => (
            <p key={note} className="ov-row ov-rest faint">
              <StatusIcon status="unk" />
              <span>{note}</span>
            </p>
          ))}
        </section>
        <div className="ov-cols">
          {alerts}
          <section className="ov-mini" aria-labelledby="ov-capacity">
            <h2 id="ov-capacity">
              Usage and capacity<span className="ov-more">{overview.metrics ? "metrics.k8s.io, now" : "requests only: no metrics API"}</span>
            </h2>
            <CapacityBar label="CPU" capacity={overview.cpu} format={formatCpu} unit=" cores" />
            <CapacityBar label="Memory" capacity={overview.memory} format={formatMemory} unit="" />
          </section>
          <section className="ov-mini" aria-labelledby="ov-heaviest">
            <h2 id="ov-heaviest">Heaviest, by memory</h2>
            {overview.namespaces.length === 0 ? (
              <p className="faint">Needs the metrics API: install metrics-server to see what uses the most.</p>
            ) : (
              <>
                <Heaviest title="Namespaces" all={overview.namespaces} />
                <Heaviest title="Workloads" all={overview.workloads} />
              </>
            )}
          </section>
          <section className="ov-mini" aria-labelledby="ov-nodes">
            <h2 id="ov-nodes">Nodes</h2>
            <ul aria-label="Nodes">
              {overview.nodes.map((node) => (
                <li key={node.name} className="ov-node">
                  <div className="ov-nm">
                    <span className="mono">{node.name}</span>
                    {node.ready ? (
                      <span className="faint">{node.controlPlane ? "control plane" : "worker"}</span>
                    ) : (
                      <span>
                        <StatusIcon status="unk" small /> NotReady
                      </span>
                    )}
                  </div>
                  <Meter label="CPU" capacity={node.cpu} />
                  <Meter label="Memory" capacity={node.memory} />
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

const share = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0);

function Heaviest({ title, all }: { title: string; all: Heavy[] }) {
  const most = all[0]?.memory || 1;
  return (
    <ul aria-label={title}>
      <li className="faint ov-sub">{title}</li>
      {all.map(({ name, memory }) => (
        <li key={name} className="ov-hrow">
          <span className="ov-hname" title={name}>
            {name}
          </span>
          <span className="ov-hval">{formatMemory(memory)}</span>
          <span className="ov-bar">
            <i style={{ width: `${share(memory, most)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A node's use of its allocatable, or its requests without the metrics API. */
function Meter({ label, capacity }: { label: string; capacity: Capacity }) {
  const value = capacity.used ?? capacity.requested;
  const percent = share(value, capacity.allocatable);
  return (
    <div className="ov-meter">
      <div className="ov-lab">
        <span>{capacity.used === null ? `${label} requested` : label}</span>
        <span>{percent}%</span>
      </div>
      <div className="ov-bar" role="img" aria-label={`${label}: ${percent}% of allocatable${capacity.used === null ? " requested" : " used"}`}>
        <i className={percent >= 90 ? "hot" : undefined} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
