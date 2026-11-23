import { formatCpu, formatMemory } from "../../../metrics";
import type { Capacity, Concern, Heavy, Overview } from "../../../overview";
import { STATUS } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./ClusterOverview.css";

type Props = {
  /** The cluster's display name. */
  cluster: string;
  overview: Overview;
  /** Why some warnings could not be read, such as the CPU throttling without a PromQL source. */
  notes?: string[];
  refreshing?: boolean;
  onRefresh: () => void;
  onOpen: (concern: Concern) => void;
};

const CHECKED = "pods, nodes, PVCs, jobs, HPAs, certificates and Argo CD apps";

/** The overview of a cluster, health first: what needs attention and why, then the use against capacity. */
export function ClusterOverview({ cluster, overview, notes = [], refreshing, onRefresh, onOpen }: Props) {
  const { concerns, healthy } = overview;
  const warnings = concerns.filter(({ fromMetrics }) => fromMetrics).length;
  const unhealthy = concerns.length - warnings;
  return (
    <div className="overview" data-region="list" tabIndex={0}>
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
            <StatusIcon status={concerns[0]?.status ?? "ok"} />
            <h2 id="ov-attn-title">{concerns.length === 0 ? "Nothing needs attention" : `${concerns.length} ${concerns.length === 1 ? "thing needs" : "things need"} attention`}</h2>
            {concerns.length > 0 && (
              <span className="faint">
                {unhealthy} unhealthy {unhealthy === 1 ? "object" : "objects"} and {warnings} metric {warnings === 1 ? "warning" : "warnings"} &middot; worst first
              </span>
            )}
          </div>
          <ul aria-label="Needs attention">
            {concerns.map((concern) => (
              <li key={`${concern.title} ${concern.kind} ${concern.namespace} ${concern.name}`} className="ov-row">
                <StatusIcon status={concern.status} label={STATUS[concern.status].label} />
                <div className="ov-what">
                  <b>
                    {concern.title}
                    {concern.fromMetrics && <span className="ov-tag">from metrics</span>}
                  </b>
                  <span className="ov-obj">{concern.namespace ? `${concern.namespace} / ${concern.name}` : concern.name}</span>
                  {concern.cause && <span className="ov-cause">{concern.cause}</span>}
                  <span className="ov-next">{concern.next}</span>
                </div>
                <Button size="sm" aria-label={`Open ${concern.kind} ${concern.name}`} onClick={() => onOpen(concern)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
          <p className="ov-row ov-rest">
            <StatusIcon status="ok" />
            <span>
              {concerns.length === 0 ? "Everything is healthy" : "Everything else is healthy"}: {healthy} {healthy === 1 ? "object" : "objects"} checked.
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
          <section className="ov-mini" aria-labelledby="ov-capacity">
            <h2 id="ov-capacity">
              Usage and capacity<span className="ov-more">{overview.metrics ? "metrics.k8s.io, now" : "requests only: no metrics API"}</span>
            </h2>
            <Usage label="CPU" capacity={overview.cpu} format={formatCpu} unit=" cores" />
            <Usage label="Memory" capacity={overview.memory} format={formatMemory} unit="" />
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

function Usage({ label, capacity, format, unit }: { label: string; capacity: Capacity; format: (value: number) => string; unit: string }) {
  const { used, requested, allocatable } = capacity;
  const parts = [used !== null && `used ${format(used)}`, `requested ${format(requested)}`, `allocatable ${format(allocatable)}${unit}`].filter(Boolean);
  return (
    <div className="ov-tri">
      <span className="ov-l">{label}</span>
      <div className="ov-tb" role="img" aria-label={`${label}: ${parts.join(", ")}`}>
        <i className="req" style={{ width: `${share(requested, allocatable)}%` }} />
        {used !== null && <i className="used" style={{ width: `${share(used, allocatable)}%` }} />}
      </div>
      <span className="mono">
        {used !== null && (
          <>
            {format(used)} <span className="faint">used</span> &middot;{" "}
          </>
        )}
        {format(requested)} <span className="faint">requested</span> &middot; {format(allocatable)}
        {unit}
      </span>
    </div>
  );
}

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
