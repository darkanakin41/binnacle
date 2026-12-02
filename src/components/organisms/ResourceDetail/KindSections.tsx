import { Fragment } from "react";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { CapacityBar } from "../../molecules/CapacityBar/CapacityBar";
import { formatCpu, formatMemory } from "../../../metrics";
import type { NodeCapacity } from "../../../overview";
import { PodSections, type OpenLogs, type Pod } from "./Containers";
import { WorkloadSections } from "./Workload";
import { age } from "../ResourceList/columns";
import type { Child, Detail } from "./ResourceDetail";
import { SecretData } from "./SecretData";
import { Section } from "./Section";
import type { SecretAccess } from "../../../secrets";
import type { Status } from "../../../theme/status";
import { apiGroup, type Condition, type KubeObject, type Ref } from "./summary";

type Props = { detail: Detail; onOpen: (ref: Ref) => void; secret?: SecretAccess; onLogs?: OpenLogs };

type MetricValue = { averageUtilization?: number; averageValue?: string; value?: string };
type MetricSource = { name?: string; metric?: { name: string }; target?: MetricValue; current?: MetricValue };
/** An autoscaling/v2 metric: `type` names the field that holds it, such as Resource and `resource`. */
type Metric = { type: string } & Record<string, unknown>;

type Hpa = {
  spec: { scaleTargetRef: { apiVersion: string; kind: string; name: string }; minReplicas?: number; maxReplicas: number; metrics?: Metric[] };
  status?: { currentReplicas?: number; desiredReplicas?: number; currentMetrics?: Metric[] | null; conditions?: Condition[] };
};
type Node = { status?: { capacity?: Record<string, string>; allocatable?: Record<string, string> } };
type Job = {
  spec: { completions?: number; parallelism?: number; backoffLimit?: number; suspend?: boolean };
  status?: { active?: number; succeeded?: number; failed?: number; startTime?: string; completionTime?: string };
};
type Secret = { type?: string; data?: Record<string, string> };
type ExternalSecret = {
  metadata: { name: string; namespace?: string };
  spec: { refreshInterval?: string; refreshPolicy?: string; secretStoreRef?: { kind?: string; name: string }; target?: { name?: string } };
  status?: { refreshTime?: string | null; conditions?: Condition[] };
};
/** A SecretStore or ClusterSecretStore: `provider` holds one key, the provider's name, such as `vault`. */
type Store = { kind: string; metadata: { name: string }; spec: { provider?: Record<string, { server?: string; region?: string }> }; status?: { conditions?: Condition[] } };
type CronJob = {
  spec: { schedule: string; timeZone?: string; suspend?: boolean; concurrencyPolicy?: string };
  status?: { lastScheduleTime?: string; lastSuccessfulTime?: string };
};

type Certificate = {
  metadata: { name: string; namespace?: string };
  spec: { secretName: string; issuerRef: { name: string; kind?: string; group?: string }; dnsNames?: string[]; commonName?: string };
  status?: { notBefore?: string; notAfter?: string; renewalTime?: string; revision?: number };
};

type ArgoHealth = { status?: string; message?: string };
/** A resource an Argo CD Application manages, as its `status.resources` lists it; `status` is Synced or OutOfSync. */
type Managed = { group?: string; kind: string; namespace?: string; name: string; status?: string; health?: ArgoHealth };
type Application = {
  metadata: { name: string; namespace?: string };
  status?: { sync?: { status?: string }; health?: ArgoHealth; resources?: Managed[]; operationState?: { phase?: string; message?: string } };
  operation?: object;
};

type TraefikRef = { name: string; namespace?: string };
type IngressRoute = {
  metadata: { namespace?: string };
  spec: {
    entryPoints?: string[];
    routes?: { match: string; middlewares?: TraefikRef[]; services?: (TraefikRef & { kind?: string; port?: number | string })[] }[];
    tls?: { secretName?: string; certResolver?: string; options?: TraefikRef };
  };
};

// The object is JSON as the API server sends it; each kind reads only the fields it shows.
const as = <T,>(object: KubeObject) => object as unknown as T;

/**
 * The sections the Overview of a Pod, a workload, an HPA, a Node, a Job, a CronJob, a Secret, an External Secrets Operator kind, a
 * cert-manager Certificate or issuer, an Argo CD Application or a Traefik IngressRoute shows before the generic ones; none for other kinds.
 */
export function KindSections({ detail, onOpen, secret, onLogs }: Props) {
  const { object } = detail;
  switch (`${apiGroup(object.apiVersion)}/${object.kind}`) {
    case "/Pod":
      return <PodSections pod={as<Pod>(object)} onLogs={onLogs} />;
    case "apps/Deployment":
    case "apps/StatefulSet":
    case "apps/DaemonSet":
    case "apps/ReplicaSet":
      return <WorkloadSections object={object} detail={detail} onOpen={onOpen} />;
    case "autoscaling/HorizontalPodAutoscaler":
      return <HpaSections hpa={as<Hpa>(object)} namespace={object.metadata.namespace ?? ""} onOpen={onOpen} />;
    case "/Node":
      return detail.nodeCapacity ? <NodeCapacitySection capacity={detail.nodeCapacity} /> : <Capacity node={as<Node>(object)} />;
    case "/PersistentVolumeClaim":
    case "/PersistentVolume":
      return <VolumeUsage usage={detail.volumeUsage} />;
    case "batch/Job":
      return <Completions job={as<Job>(object)} />;
    case "batch/CronJob":
      return <CronJobSections cronJob={as<CronJob>(object)} detail={detail} onOpen={onOpen} />;
    case "/Secret": {
      const [source, store] = detail.upstream;
      return (
        <>
          {source?.kind === "ExternalSecret" && <ExternalSecretSections externalSecret={as<ExternalSecret>(source)} store={store && as<Store>(store)} onOpen={onOpen} />}
          {detail.certificate && <Issuance certificate={as<Certificate>(detail.certificate)} from="Secret" onOpen={onOpen} />}
          <SecretData {...as<Secret>(object)} access={secret} />
        </>
      );
    }
    case "external-secrets.io/ExternalSecret":
      return <ExternalSecretSections externalSecret={as<ExternalSecret>(object)} store={detail.upstream[0] && as<Store>(detail.upstream[0])} onOpen={onOpen} />;
    case "external-secrets.io/SecretStore":
    case "external-secrets.io/ClusterSecretStore":
      return <StoreSections store={as<Store>(object)} readers={detail.children} onOpen={onOpen} />;
    case "cert-manager.io/Certificate":
      return (
        <>
          <Issuance certificate={as<Certificate>(object)} from="Certificate" onOpen={onOpen} />
          <Section title="Requests">
            <Children kind="CertificateRequest" group="cert-manager.io" items={detail.children} onOpen={onOpen} />
          </Section>
        </>
      );
    case "argoproj.io/Application":
      return <ApplicationSections application={as<Application>(object)} onOpen={onOpen} />;
    case "traefik.io/IngressRoute":
      return <IngressRouteSections ingressRoute={as<IngressRoute>(object)} routes={detail.routes} onOpen={onOpen} />;
    case "cert-manager.io/Issuer":
    case "cert-manager.io/ClusterIssuer":
      return (
        <Section title="Certificates">
          <Children kind="Certificate" group="cert-manager.io" items={detail.children} onOpen={onOpen} />
        </Section>
      );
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

/** Each metric of an HPA, by name, with its current value from the status (if any) and its target; a utilization also as numbers. */
// The API server sends `currentMetrics: null` before the first reading.
export function hpaMetrics(metrics: Metric[] = [], current?: Metric[] | null) {
  const source = (metric: Metric) => metric[metric.type.charAt(0).toLowerCase() + metric.type.slice(1)] as MetricSource | undefined;
  const name = (metric: Metric) => source(metric)?.name ?? source(metric)?.metric?.name ?? "";
  return metrics.map((metric) => {
    const now = current?.find((status) => status.type === metric.type && name(status) === name(metric));
    return {
      name: name(metric),
      type: metric.type,
      current: (now && shown(source(now)?.current)) ?? "unknown",
      target: shown(source(metric)?.target) ?? "",
      currentUtilization: now && source(now)?.current?.averageUtilization,
      targetUtilization: source(metric)?.target?.averageUtilization,
    };
  });
}

/** The replicas the utilization metrics ask for before the replica range caps them, as the HPA computes them; undefined without one. */
export function uncappedReplicas({ spec, status }: Hpa): number | undefined {
  const replicas = status?.currentReplicas;
  if (!replicas) return undefined;
  const wanted = hpaMetrics(spec.metrics, status?.currentMetrics).flatMap(({ currentUtilization: now, targetUtilization: target }) =>
    now !== undefined && target ? [Math.ceil((replicas * now) / target)] : [],
  );
  return wanted.length > 0 ? Math.max(...wanted) : undefined;
}

type Cause = { status: Status; title: string; text: string };

const sentence = (text = "") => text.charAt(0).toUpperCase() + text.slice(1) + (text && !text.endsWith(".") ? "." : "");

/** Why an HPA does not follow its metrics, from its AbleToScale, ScalingActive and ScalingLimited conditions; undefined when it does. */
export function hpaCause(hpa: Hpa): Cause | undefined {
  const { spec, status } = hpa;
  const condition = (type: string) => status?.conditions?.find((c) => c.type === type);
  const unable = condition("AbleToScale");
  if (unable?.status === "False") return { status: "fail", title: `Cannot scale, ${unable.reason}`, text: sentence(unable.message) };
  const inactive = condition("ScalingActive");
  // ScalingDisabled: the target has 0 replicas, which the HPA leaves alone.
  if (inactive?.status === "False")
    return inactive.reason === "ScalingDisabled"
      ? { status: "pend", title: "Scaling is off", text: sentence(inactive.message) }
      : { status: "fail", title: `Cannot read its metrics, ${inactive.reason}`, text: sentence(inactive.message) };
  const limited = condition("ScalingLimited");
  if (limited?.status !== "True") return undefined;
  const min = spec.minReplicas ?? 1;
  const above = hpaMetrics(spec.metrics, status?.currentMetrics).find(
    ({ currentUtilization: now, targetUtilization: target }) => now !== undefined && target !== undefined && now > target,
  );
  switch (limited.reason) {
    case "TooManyReplicas": {
      const wanted = uncappedReplicas(hpa);
      return {
        status: "limit",
        title: `Capped at ${spec.maxReplicas} replicas${wanted && wanted > spec.maxReplicas ? `, wants ${wanted}` : ""}`,
        text: `${above ? `${above.name} is at ${above.current} against a ${above.target} target. ` : ""}The autoscaler would add pods, but the maximum is ${spec.maxReplicas}.`,
      };
    }
    case "TooFewReplicas":
      return { status: "limit", title: `Held at the minimum of ${min} replicas`, text: `The metrics ask for fewer pods, but the minimum is ${min}.` };
    default:
      return { status: "limit", title: `Limited, ${limited.reason}`, text: sentence(limited.message) };
  }
}

function HpaSections({ hpa, namespace, onOpen }: { hpa: Hpa; namespace: string; onOpen: (ref: Ref) => void }) {
  const { spec, status } = hpa;
  const target = spec.scaleTargetRef;
  const cause = hpaCause(hpa);
  const wanted = cause?.title.startsWith("Capped") ? uncappedReplicas(hpa) : undefined;
  const replicas: [string, number | undefined, string?][] = [
    ["Minimum", spec.minReplicas ?? 1],
    ["Current", status?.currentReplicas],
    ["Desired", status?.desiredReplicas, wanted && wanted > spec.maxReplicas ? `${wanted} before the cap` : undefined],
    ["Maximum", spec.maxReplicas],
  ];
  return (
    <>
      {cause && (
        <section className={`callout ${cause.status === "fail" ? "fail" : "pend"}`} aria-label="Scaling cause">
          <StatusIcon status={cause.status} />
          <div className="c-body">
            <strong>{cause.title}</strong>
            <p>{cause.text}</p>
          </div>
        </section>
      )}
      <Section title="Scales">
        <div className="chain">
          <button type="button" className="link" onClick={() => onOpen({ group: apiGroup(target.apiVersion), kind: target.kind, namespace, name: target.name })}>
            <span className="k">{target.kind}</span> {target.name}
          </button>
        </div>
      </Section>
      <Section title="Replicas">
        <dl className="stats">
          {replicas.map(([term, value, note]) => (
            <div key={term} className={note ? "stat hl" : "stat"}>
              <dt>{term}</dt>
              <dd>
                {value ?? "-"}
                {note && <span className="s">{note}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </Section>
      {spec.metrics && (
        <Section title="Metrics">
          <div className="metrics">
            {hpaMetrics(spec.metrics, status?.currentMetrics).map((metric) => {
              const { currentUtilization: now, targetUtilization: goal } = metric;
              // A utilization above 100% stretches the scale, so the bar and the target tick still fit.
              const scale = Math.max(100, now ?? 0, goal ?? 0);
              return (
                <div key={`${metric.type}/${metric.name}`} className="metric">
                  <span>
                    {metric.name} <span className="faint">{metric.type}</span>
                  </span>
                  {goal !== undefined ? (
                    <span className="mbar" role="img" aria-label={`${metric.name}: ${metric.current} of a ${metric.target} target`}>
                      {now !== undefined && <i className={now > goal ? "over" : "under"} style={{ width: `${(now / scale) * 100}%` }} />}
                      <span className="tgt" style={{ left: `${(goal / scale) * 100}%` }} />
                    </span>
                  ) : (
                    <span />
                  )}
                  <span className="mono">
                    {metric.current} <span className="faint">/ {metric.target} target</span>
                  </span>
                </div>
              );
            })}
          </div>
        </Section>
      )}
    </>
  );
}

function NodeCapacitySection({ capacity }: { capacity: NodeCapacity }) {
  return (
    <Section title="Used, requested, allocatable">
      <div className="tris">
        <CapacityBar label="CPU" capacity={capacity.cpu} format={formatCpu} unit=" cores" />
        <CapacityBar label="Memory" capacity={capacity.memory} format={formatMemory} unit="" />
        <CapacityBar label="Pods" capacity={capacity.pods} format={String} unit="" />
      </div>
    </Section>
  );
}

function VolumeUsage({ usage }: { usage: Detail["volumeUsage"] }) {
  if (!usage) {
    return (
      <Section title="Usage">
        <p className="faint">No usage: the kubelet reports it while a running pod mounts the volume, and reading it needs get on nodes/proxy.</p>
      </Section>
    );
  }
  const { used, capacity } = usage;
  const percent = capacity > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0;
  return (
    <Section title="Usage">
      <div className="ov-tri">
        <span className="ov-l">Disk</span>
        <div className="ov-tb" role="img" aria-label={`Disk: used ${formatMemory(used)} of ${formatMemory(capacity)}, ${percent}%`}>
          <i className="used" style={{ width: `${percent}%` }} />
        </div>
        <span className="mono">
          {formatMemory(used)} <span className="faint">used</span> &middot; {formatMemory(capacity)} <span className="faint">({percent}%)</span>
        </span>
      </div>
    </Section>
  );
}

/** A node's capacity against its allocatable, when the user may not list the pods its requests come from. */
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

const ESO = "external-secrets.io";
const ready = (conditions?: Condition[]) => conditions?.find(({ type }) => type === "Ready");
const described = ({ status, reason, message }: Condition) => `${[status, reason].filter(Boolean).join(" ")}${message ? `: ${message}` : ""}`;

/** The provider of a store by its key in `spec.provider`, with the server or region it names, if any. */
function provider(store: Store) {
  const [name, config] = Object.entries(store.spec.provider ?? {})[0] ?? [];
  return name && [name, config?.server ?? config?.region].filter(Boolean).join(" ");
}

/**
 * Where a Secret of External Secrets Operator comes from, each link opening its detail, and how its sync goes. ESO
 * keeps the provider's own error out of the API, as it may hold secret values, so the last error is the one of its
 * Ready condition; a store that fails its validation says why on its own.
 */
function ExternalSecretSections({ externalSecret: { metadata, spec, status }, store, onOpen }: { externalSecret: ExternalSecret; store?: Store; onOpen: (ref: Ref) => void }) {
  const namespace = metadata.namespace ?? "";
  const storeKind = spec.secretStoreRef?.kind ?? "SecretStore";
  const storeName = spec.secretStoreRef?.name;
  const links: { ref?: Ref; kind: string; name: string }[] = [
    { ref: { group: "", kind: "Secret", namespace, name: spec.target?.name ?? metadata.name }, kind: "Secret", name: spec.target?.name ?? metadata.name },
    { ref: { group: ESO, kind: "ExternalSecret", namespace, name: metadata.name }, kind: "ExternalSecret", name: metadata.name },
    ...(storeName ? [{ ref: { group: ESO, kind: storeKind, namespace, name: storeName }, kind: storeKind, name: storeName }] : []),
    ...(store && provider(store) ? [{ kind: "Provider", name: provider(store)! }] : []),
  ];
  const condition = ready(status?.conditions);
  const storeReady = ready(store?.status?.conditions);
  return (
    <>
      <Section title="Where it comes from">
        <div className="chain">
          {links.map(({ ref, kind, name }, i) => (
            <Fragment key={kind}>
              {i > 0 && (
                <>
                  <span className="faint" aria-hidden="true">
                    &larr;
                  </span>
                  <span className="sr">from</span>
                </>
              )}
              {ref ? (
                <button type="button" className="link" onClick={() => onOpen(ref)}>
                  <span className="k">{kind}</span> {name}
                </button>
              ) : (
                <span>
                  <span className="k">{kind}</span> {name}
                </span>
              )}
            </Fragment>
          ))}
        </div>
      </Section>
      <Section title="Sync">
        <Rows
          rows={[
            ["Ready", condition ? `${condition.status}${condition.reason ? `, ${condition.reason}` : ""}` : "Unknown"],
            ["Last error", condition?.status === "False" ? condition.message : undefined],
            ["Store", storeReady && storeReady.status !== "True" ? described(storeReady) : undefined],
            ["Last sync", ago(status?.refreshTime ?? undefined) ?? "Never"],
            // ESO's default interval; a refresh policy other than Periodic ignores it.
            ["Refresh every", spec.refreshPolicy && spec.refreshPolicy !== "Periodic" ? `Never, ${spec.refreshPolicy}` : (spec.refreshInterval ?? "1h")],
          ]}
        />
      </Section>
    </>
  );
}

function StoreSections({ store, readers, onOpen }: { store: Store; readers: Child[] | null; onOpen: (ref: Ref) => void }) {
  return (
    <>
      <Section title="Provider">
        <Rows rows={[["Provider", provider(store) || undefined]]} />
      </Section>
      <Section title="Read by">
        <Children kind="ExternalSecret" group={ESO} items={readers} onOpen={onOpen} />
      </Section>
    </>
  );
}

/**
 * Where a TLS Secret comes from, Secret <- Certificate <- issuer, each a link but the object shown, and when the
 * certificate expires and renews, from the Certificate status: the Secret's data stays unread.
 */
function Issuance({ certificate: { metadata, spec, status }, from, onOpen }: { certificate: Certificate; from: "Secret" | "Certificate"; onOpen: (ref: Ref) => void }) {
  const namespace = metadata.namespace ?? "";
  const issuer = spec.issuerRef;
  const issuerKind = issuer.kind ?? "Issuer";
  const chain: [Ref, boolean][] = [
    [{ group: "", kind: "Secret", namespace, name: spec.secretName }, from === "Secret"],
    [{ group: "cert-manager.io", kind: "Certificate", namespace, name: metadata.name }, from === "Certificate"],
    [{ group: issuer.group ?? "cert-manager.io", kind: issuerKind, namespace: issuerKind === "ClusterIssuer" ? "" : namespace, name: issuer.name }, false],
  ];
  return (
    <>
      <Section title="Where it comes from">
        <div className="chain">
          {chain.map(([ref, here], i) => (
            <span key={ref.kind} className="chain">
              {i > 0 && <span aria-hidden="true">&larr;</span>}
              {here ? (
                <span>
                  <span className="k">{ref.kind}</span> {ref.name}
                </span>
              ) : (
                <button type="button" className="link" onClick={() => onOpen(ref)}>
                  <span className="k">{ref.kind}</span> {ref.name}
                </button>
              )}
            </span>
          ))}
        </div>
      </Section>
      <Section title="Validity">
        <Validity status={status} />
        <Rows rows={[["Names", [spec.commonName, ...(spec.dnsNames ?? [])].filter(Boolean).join(", ") || undefined]]} />
      </Section>
    </>
  );
}

const DAY = 86_400_000;
const daysBetween = (from: string | number, to: string) => Math.round((Date.parse(to) - (typeof from === "number" ? from : Date.parse(from))) / DAY);
const plural = (count: number) => `${count} day${Math.abs(count) === 1 ? "" : "s"}`;
const share = (part: number, whole: number) => `${Math.min(100, Math.max(0, (part / whole) * 100))}%`;

/** When a certificate expires and renews, in days from now, and its lifetime from issue to expiry with the renewal marked. */
function Validity({ status }: { status: Certificate["status"] }) {
  const { notBefore, notAfter, renewalTime, revision } = status ?? {};
  if (!notAfter) return <p className="faint">Not issued yet.</p>;
  const now = Date.now();
  const left = daysBetween(now, notAfter);
  const life = notBefore && daysBetween(notBefore, notAfter);
  const stats: [string, string, string?][] = [["Expires", left < 0 ? `${plural(-left)} ago` : plural(left), new Date(notAfter).toLocaleString()]];
  if (renewalTime) {
    const due = Date.parse(renewalTime) < now ? "due" : `in ${plural(daysBetween(now, renewalTime))}`;
    stats.push(["Renews", due, `${new Date(renewalTime).toLocaleDateString()}, ${plural(daysBetween(renewalTime, notAfter))} before expiry`]);
  }
  stats.push(["Revision", revision === undefined ? "-" : String(revision), notBefore && `last issued ${age(notBefore)} ago`]);
  return (
    <>
      <dl className="stats">
        {stats.map(([term, value, note]) => (
          <div key={term} className="stat">
            <dt>{term}</dt>
            <dd>
              {value}
              {note && <span className="s">{note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {notBefore && life ? (
        <>
          <div className="lifebar" role="img" aria-label={`Certificate lifetime: ${daysBetween(notBefore, new Date(now).toISOString())} of ${plural(life)} used${renewalTime ? `, renewal at day ${daysBetween(notBefore, renewalTime)}` : ""}`}>
            <i style={{ width: share(now - Date.parse(notBefore), Date.parse(notAfter) - Date.parse(notBefore)) }} />
            {renewalTime && <span className="mark" title="Renewal" style={{ left: share(Date.parse(renewalTime) - Date.parse(notBefore), Date.parse(notAfter) - Date.parse(notBefore)) }} />}
          </div>
          <div className="lifelegend faint">
            <span>Issued {new Date(notBefore).toLocaleDateString()}</span>
            {renewalTime && <span className="push">renewal &#9662; day {daysBetween(notBefore, renewalTime)}</span>}
            <span className={renewalTime ? undefined : "push"}>expiry day {life}</span>
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * The pods on a node or of a workload, the jobs of a CronJob, the ExternalSecrets of a store, the requests of a Certificate or the
 * Certificates of an issuer, each opening its own detail.
 */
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
          <span className="faint">{kind === "Job" ? age(created) : `${namespace}, ${age(created)}`}</span>
        </li>
      ))}
    </ul>
  );
}

/** The status of an Argo CD health, as crates/binnacle-kube/src/health.rs reads it; undefined for a resource without one. */
export function argoStatus(health?: string): Status | undefined {
  switch (health) {
    case undefined:
    case "":
      return undefined;
    case "Degraded":
    case "Missing":
      return "fail";
    case "Unknown":
      return "unk";
    case "Progressing":
      return "pend";
    default:
      return "ok";
  }
}

function Health({ health }: { health?: ArgoHealth }) {
  const status = argoStatus(health?.status);
  return status ? <StatusIcon status={status} small /> : <span className="ico sm" />;
}

/**
 * What an Argo CD Application manages, with the health and sync of each, the resources out of sync, and what needs the
 * Argo CD API. Each managed resource opens its own detail.
 */
// shortcut: one level, from status.resources; the ReplicaSets and pods below come from the Argo CD API's resource tree.
function ApplicationSections({ application: { metadata, status, operation }, onOpen }: { application: Application; onOpen: (ref: Ref) => void }) {
  const resources = status?.resources;
  const outOfSync = resources?.filter((resource) => resource.status === "OutOfSync") ?? [];
  const ref = (resource: Managed): Ref => ({ group: resource.group ?? "", kind: resource.kind, namespace: resource.namespace ?? "", name: resource.name });
  const link = (resource: Managed) => (
    <button type="button" className="link" onClick={() => onOpen(ref(resource))}>
      <span className="k">{resource.kind}</span> {resource.name}
    </button>
  );
  const last = status?.operationState;
  return (
    <>
      <Section title="Sync">
        <Rows
          rows={[
            ["Sync", status?.sync?.status ?? "Unknown"],
            ["Health", status?.health?.status ?? "Unknown"],
            ["Operation", operation ? "Running" : last ? [last.phase, last.message].filter(Boolean).join(": ") : undefined],
          ]}
        />
        <p className="faint">Sync and Refresh write the Application through the Kubernetes API: your Kubernetes RBAC applies, Argo CD projects and roles do not.</p>
      </Section>
      <Section title="Resources">
        {resources === undefined ? (
          <p className="faint">Argo CD has not compared it with Git yet.</p>
        ) : (
          <ul className="children">
            <li>
              <Health health={status?.health} />
              <span>
                <span className="k">Application</span> {metadata.name}
              </span>
              <span>{status?.health?.status}</span>
              <span>{status?.sync?.status}</span>
            </li>
            {resources.map((resource) => (
              <li key={`${resource.group}/${resource.kind}/${resource.namespace}/${resource.name}`} className="managed">
                <Health health={resource.health} />
                {link(resource)}
                <span title={resource.health?.message}>{resource.health?.status}</span>
                <span>{resource.status}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Out of sync">
        {outOfSync.length === 0 ? (
          <p className="faint">None.</p>
        ) : (
          <ul className="children">
            {outOfSync.map((resource) => (
              <li key={`${resource.group}/${resource.kind}/${resource.namespace}/${resource.name}`}>
                {link(resource)}
                <span className="faint">{resource.namespace}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Diff, history and rollback">
        <p>The Diff and History tabs show what differs from Git and the syncs to roll back to, once the Argo CD API is set in Settings &gt; Clusters.</p>
        <p className="faint">They go through the Argo CD API, so Argo CD projects and roles apply there. Through the Kubernetes API, Binnacle knows which resources are out of sync, not what Git wants them to be.</p>
      </Section>
    </>
  );
}

const TRAEFIK = "traefik.io";

/** A link to the object a Traefik reference names; plain text for one of another provider, as `api@internal`. */
function TraefikLink({ target, onOpen, label }: { target: Ref; onOpen: (ref: Ref) => void; label?: string }) {
  const text = (
    <>
      <span className="k">{target.kind}</span> {target.name}
      {label && <span className="faint"> {label}</span>}
    </>
  );
  if (target.name.includes("@")) return <span>{text}</span>;
  return (
    <button type="button" className="link" onClick={() => onOpen(target)}>
      {text}
    </button>
  );
}

/**
 * Where an IngressRoute sends a request: per route, its rule, the hosts and paths read from it, its middlewares and its
 * backend services, each a link; then its TLS. A rule the parser does not read shows raw only.
 */
function IngressRouteSections({ ingressRoute: { metadata, spec }, routes, onOpen }: { ingressRoute: IngressRoute; routes: Detail["routes"]; onOpen: (ref: Ref) => void }) {
  const namespace = metadata.namespace ?? "";
  const tls = spec.tls;
  return (
    <>
      <Section title="Routes">
        {(spec.routes ?? []).length === 0 && <p className="faint">None.</p>}
        {spec.routes?.map((route, i) => {
          const matched = routes[i];
          return (
            <dl key={i} className="kv">
              <div className="kv-row">
                <dt>Rule</dt>
                <dd>
                  <code>{route.match}</code>
                </dd>
              </div>
              {matched && matched.hosts.length > 0 && (
                <div className="kv-row">
                  <dt>Hosts</dt>
                  <dd>{matched.hosts.join(", ")}</dd>
                </div>
              )}
              {matched && matched.paths.length > 0 && (
                <div className="kv-row">
                  <dt>Paths</dt>
                  <dd>{matched.paths.join(", ")}</dd>
                </div>
              )}
              {route.middlewares && route.middlewares.length > 0 && (
                <div className="kv-row">
                  <dt>Middlewares</dt>
                  <dd className="chain">
                    {route.middlewares.map((middleware) => (
                      <TraefikLink key={`${middleware.namespace}/${middleware.name}`} target={{ group: TRAEFIK, kind: "Middleware", namespace: middleware.namespace ?? namespace, name: middleware.name }} onOpen={onOpen} />
                    ))}
                  </dd>
                </div>
              )}
              <div className="kv-row">
                <dt>Services</dt>
                <dd className="chain">
                  {route.services?.map((service) => {
                    const kind = service.kind ?? "Service";
                    const group = kind === "TraefikService" ? TRAEFIK : "";
                    return (
                      <TraefikLink
                        key={`${kind}/${service.namespace}/${service.name}`}
                        target={{ group, kind, namespace: service.namespace ?? namespace, name: service.name }} onOpen={onOpen}
                        label={service.port === undefined ? undefined : `:${service.port}`}
                      />
                    );
                  }) ?? <span className="faint">None</span>}
                </dd>
              </div>
            </dl>
          );
        })}
      </Section>
      <Section title="TLS">
        {tls ? (
          <dl className="kv">
            {tls.secretName && (
              <div className="kv-row">
                <dt>Secret</dt>
                <dd className="chain">
                  <TraefikLink target={{ group: "", kind: "Secret", namespace, name: tls.secretName }} onOpen={onOpen} />
                </dd>
              </div>
            )}
            {tls.certResolver && (
              <div className="kv-row">
                <dt>Resolver</dt>
                <dd>{tls.certResolver}</dd>
              </div>
            )}
            {tls.options && (
              <div className="kv-row">
                <dt>Options</dt>
                <dd className="chain">
                  <TraefikLink target={{ group: TRAEFIK, kind: "TLSOption", namespace: tls.options.namespace ?? namespace, name: tls.options.name }} onOpen={onOpen} />
                </dd>
              </div>
            )}
            {!tls.secretName && !tls.certResolver && (
              <div className="kv-row">
                <dt>Certificate</dt>
                <dd>Traefik's default</dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="faint">None.</p>
        )}
      </Section>
      {spec.entryPoints && (
        <Section title="Entry points">
          <p>{spec.entryPoints.join(", ")}</p>
        </Section>
      )}
    </>
  );
}
