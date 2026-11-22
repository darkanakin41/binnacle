import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { age } from "../ResourceList/columns";
import type { Child, Detail } from "./ResourceDetail";
import { SecretData } from "./SecretData";
import { Section } from "./Section";
import type { SecretAccess } from "../../../secrets";
import { apiGroup, type KubeObject, type Ref } from "./summary";

type Props = { detail: Detail; onOpen: (ref: Ref) => void; secret?: SecretAccess };

type MetricValue = { averageUtilization?: number; averageValue?: string; value?: string };
type MetricSource = { name?: string; metric?: { name: string }; target?: MetricValue; current?: MetricValue };
/** An autoscaling/v2 metric: `type` names the field that holds it, such as Resource and `resource`. */
type Metric = { type: string } & Record<string, unknown>;

type Hpa = {
  spec: { scaleTargetRef: { apiVersion: string; kind: string; name: string }; minReplicas?: number; maxReplicas: number; metrics?: Metric[] };
  status?: { currentReplicas?: number; desiredReplicas?: number; currentMetrics?: Metric[] | null };
};
type Node = { status?: { capacity?: Record<string, string>; allocatable?: Record<string, string> } };
type Job = {
  spec: { completions?: number; parallelism?: number; backoffLimit?: number; suspend?: boolean };
  status?: { active?: number; succeeded?: number; failed?: number; startTime?: string; completionTime?: string };
};
type Secret = { type?: string; data?: Record<string, string> };
type CronJob = {
  spec: { schedule: string; timeZone?: string; suspend?: boolean; concurrencyPolicy?: string };
  status?: { lastScheduleTime?: string; lastSuccessfulTime?: string };
};

// The object is JSON as the API server sends it; each kind reads only the fields it shows.
const as = <T,>(object: KubeObject) => object as unknown as T;

/** The sections the Overview of an HPA, a Node, a Job, a CronJob or a Secret shows before the generic ones; none for other kinds. */
export function KindSections({ detail, onOpen, secret }: Props) {
  const { object } = detail;
  switch (`${apiGroup(object.apiVersion)}/${object.kind}`) {
    case "autoscaling/HorizontalPodAutoscaler":
      return <HpaSections hpa={as<Hpa>(object)} namespace={object.metadata.namespace ?? ""} onOpen={onOpen} />;
    case "/Node":
      return <Capacity node={as<Node>(object)} />;
    case "batch/Job":
      return <Completions job={as<Job>(object)} />;
    case "batch/CronJob":
      return <CronJobSections cronJob={as<CronJob>(object)} detail={detail} onOpen={onOpen} />;
    case "/Secret":
      return <SecretData {...as<Secret>(object)} access={secret} />;
    default:
      return null;
  }
}

function Rows({ rows }: { rows: [string, string | number | undefined][] }) {
  return (
    <dl className="kv">
      {rows.map(
        ([term, value]) =>
          value !== undefined && (
            <div key={term} className="kv-row">
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ),
      )}
    </dl>
  );
}

const shown = (value: MetricValue | undefined) =>
  value?.averageUtilization !== undefined ? `${value.averageUtilization}%` : (value?.averageValue ?? value?.value);

/** Each metric of an HPA, by name, with its current value from the status (if any) and its target. */
// The API server sends `currentMetrics: null` before the first reading.
export function hpaMetrics(metrics: Metric[] = [], current?: Metric[] | null) {
  const source = (metric: Metric) => metric[metric.type.charAt(0).toLowerCase() + metric.type.slice(1)] as MetricSource | undefined;
  const name = (metric: Metric) => source(metric)?.name ?? source(metric)?.metric?.name ?? "";
  return metrics.map((metric) => {
    const now = current?.find((status) => status.type === metric.type && name(status) === name(metric));
    return { name: name(metric), type: metric.type, current: (now && shown(source(now)?.current)) ?? "unknown", target: shown(source(metric)?.target) ?? "" };
  });
}

function HpaSections({ hpa: { spec, status }, namespace, onOpen }: { hpa: Hpa; namespace: string; onOpen: (ref: Ref) => void }) {
  const target = spec.scaleTargetRef;
  const replicas: [string, number | undefined][] = [
    ["Minimum", spec.minReplicas ?? 1],
    ["Current", status?.currentReplicas],
    ["Desired", status?.desiredReplicas],
    ["Maximum", spec.maxReplicas],
  ];
  return (
    <>
      <Section title="Scales">
        <div className="chain">
          <button type="button" className="link" onClick={() => onOpen({ group: apiGroup(target.apiVersion), kind: target.kind, namespace, name: target.name })}>
            <span className="k">{target.kind}</span> {target.name}
          </button>
        </div>
      </Section>
      <Section title="Replicas">
        <dl className="stats">
          {replicas.map(([term, value]) => (
            <div key={term} className="stat">
              <dt>{term}</dt>
              <dd>{value ?? "-"}</dd>
            </div>
          ))}
        </dl>
      </Section>
      {spec.metrics && (
        <Section title="Metrics">
          <dl className="kv">
            {hpaMetrics(spec.metrics, status?.currentMetrics).map((metric) => (
              <div key={`${metric.type}/${metric.name}`} className="kv-row">
                <dt>
                  {metric.name} <span className="faint">{metric.type}</span>
                </dt>
                <dd>
                  {metric.current} <span className="faint">/ {metric.target} target</span>
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
    </>
  );
}

function Capacity({ node: { status } }: { node: Node }) {
  const resources = Object.keys(status?.capacity ?? {});
  if (resources.length === 0) return null;
  return (
    <Section title="Capacity">
      <table className="captable">
        <thead>
          <tr>
            <th scope="col">Resource</th>
            <th scope="col">Allocatable</th>
            <th scope="col">Capacity</th>
          </tr>
        </thead>
        <tbody>
          {resources.map((resource) => (
            <tr key={resource}>
              <th scope="row">{resource}</th>
              <td>{status?.allocatable?.[resource] ?? "-"}</td>
              <td>{status?.capacity?.[resource]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

const ago = (time?: string) => time && `${age(time)} ago`;

function Completions({ job: { spec, status } }: { job: Job }) {
  const succeeded = status?.succeeded ?? 0;
  const end = status?.completionTime;
  return (
    <Section title="Completions">
      <Rows
        rows={[
          ["Succeeded", spec.completions === undefined ? succeeded : `${succeeded} of ${spec.completions}`],
          ["Active", status?.active ?? 0],
          ["Failed", `${status?.failed ?? 0}, back-off limit ${spec.backoffLimit ?? 6}`],
          ["Parallelism", spec.parallelism],
          ["Suspended", spec.suspend ? "Yes" : undefined],
          ["Started", ago(status?.startTime)],
          ["Duration", status?.startTime && end ? age(status.startTime, Date.parse(end)) : undefined],
        ]}
      />
    </Section>
  );
}

function CronJobSections({ cronJob: { spec, status }, detail, onOpen }: { cronJob: CronJob; detail: Detail; onOpen: (ref: Ref) => void }) {
  const next = detail.nextRun;
  return (
    <>
      <Section title="Schedule">
        <Rows
          rows={[
            ["Schedule", spec.schedule],
            ["Time zone", spec.timeZone ?? "None, read as UTC"],
            ["Concurrency", spec.concurrencyPolicy ?? "Allow"],
            ["Suspended", spec.suspend ? "Yes" : "No"],
            ["Last run", ago(status?.lastScheduleTime) ?? "Never"],
            ["Last success", ago(status?.lastSuccessfulTime) ?? "Never"],
            ["Next run", spec.suspend ? "None while suspended" : next ? `in ${age(new Date().toISOString(), Date.parse(next))}, ${new Date(next).toLocaleString()}` : "Unknown"],
          ]}
        />
      </Section>
      <Section title="Jobs">
        <Children kind="Job" group="batch" items={detail.children} onOpen={onOpen} />
      </Section>
    </>
  );
}

/** The pods on a node or the jobs of a CronJob, each opening its own detail. */
export function Children({ kind, group, items, onOpen }: { kind: string; group: string; items: Child[] | null; onOpen: (ref: Ref) => void }) {
  if (items === null) return <p className="faint">You cannot list them.</p>;
  if (items.length === 0) return <p className="faint">None.</p>;
  return (
    <ul className="children">
      {items.map(({ namespace, name, created, status, health }) => (
        <li key={`${namespace}/${name}`}>
          <StatusIcon status={health.status} small />
          <button type="button" className="link" onClick={() => onOpen({ group, kind, namespace, name })}>
            <span className="k">{kind}</span> {name}
          </button>
          <span>{status}</span>
          <span className="faint">{kind === "Pod" ? `${namespace}, ${age(created)}` : age(created)}</span>
        </li>
      ))}
    </ul>
  );
}
