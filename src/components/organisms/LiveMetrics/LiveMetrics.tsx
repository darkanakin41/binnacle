import { amount, formatCpu, formatMemory, INTERVAL_SECONDS, total, type Amount, type Live } from "../../../metrics";
import { Button } from "../../atoms/Button/Button";
import { Section } from "../ResourceDetail/Section";
import "./LiveMetrics.css";

type Props = Live & {
  /** What the use compares to: the pod's limits or the node's allocatable. */
  bounds: Partial<Amount>;
  boundLabel: "limit" | "allocatable";
  /** The restarts of a pod's containers, by name. */
  restarts?: Record<string, number>;
  /** Opens the cluster's metrics settings, offered when no sample could be read. */
  onSetUp?: () => void;
};

const SOURCES = { metricsApi: "metrics.k8s.io", kubelet: "the kubelet stats summary" };

/** The CPU and memory use of a node or a pod, from the samples taken since the view opened, for a scrolling detail body. */
export function LiveMetrics({ samples, latest, error, bounds, boundLabel, restarts, onSetUp }: Props) {
  if (!latest) {
    return (
      <>
        {error ? (
          <section className="metrics-state" aria-label="No metrics">
            <b>No metrics</b>
            <p>{error}</p>
            <p className="faint">Install metrics-server, or ask for get on nodes/proxy to read the kubelet stats.</p>
            {onSetUp && (
              <Button size="sm" onClick={onSetUp}>
                Set up metrics
              </Button>
            )}
          </section>
        ) : (
          <p className="faint">Reading the first sample...</p>
        )}
      </>
    );
  }
  const now = total(latest);
  return (
    <>
      <p className="faint metrics-note">
        Live only: {SOURCES[latest.source]}, sampled every {INTERVAL_SECONDS} s while this view is open.
      </p>
      {error && (
        <p className="metrics-error" role="alert">
          The last sample failed: {error}
        </p>
      )}
      <div className="metrics-cards">
        <Card title="CPU" values={samples.map(({ cpu }) => cpu)} now={now.cpu} bound={bounds.cpu} boundLabel={boundLabel} format={formatCpu} />
        <Card title="Memory" values={samples.map(({ memory }) => memory)} now={now.memory} bound={bounds.memory} boundLabel={boundLabel} format={formatMemory} />
      </div>
      {latest.containers.length > 0 && (
        <Section title="Per container, now">
          <table className="captable">
            <thead>
              <tr>
                <th scope="col">Container</th>
                <th scope="col">CPU</th>
                <th scope="col">Memory</th>
                {restarts && <th scope="col">Restarts</th>}
              </tr>
            </thead>
            <tbody>
              {latest.containers.map(({ name, ...usage }) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{formatCpu(amount(usage).cpu)}</td>
                  <td>{formatMemory(amount(usage).memory)}</td>
                  {restarts && <td>{restarts[name] ?? "-"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}

type CardProps = { title: string; values: number[]; now: number; bound?: number; boundLabel: string; format: (value: number) => string };

function Card({ title, values, now, bound, boundLabel, format }: CardProps) {
  return (
    <section className="metrics-card" aria-label={title}>
      <div className="metrics-head">
        <b>{title}</b>
        <span className="metrics-now">{format(now)}</span>
      </div>
      <div className="metrics-share">
        {bound ? (
          <>
            {Math.round((now / bound) * 100)}% <span className="faint">of {format(bound)} {boundLabel}</span>
          </>
        ) : (
          <span className="faint">No {boundLabel} set</span>
        )}
      </div>
      <Sparkline values={values} max={Math.max(bound ?? 0, ...values) || 1} label={`${title} samples since the view opened`} />
    </section>
  );
}

const WIDTH = 280;
const HEIGHT = 60;

function Sparkline({ values, max, label }: { values: number[]; max: number; label: string }) {
  // A first sample draws a flat line rather than a lone point.
  const points = values.length === 1 ? [values[0], values[0]] : values;
  const line = points.map((value, i) => `${i ? "L" : "M"}${((i * WIDTH) / (points.length - 1)).toFixed(1)} ${(HEIGHT - (value / max) * HEIGHT).toFixed(1)}`).join(" ");
  return (
    <svg className="metrics-spark" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path className="metrics-area" d={`${line} L${WIDTH} ${HEIGHT} L0 ${HEIGHT}Z`} />
      <path className="metrics-line" d={line} />
    </svg>
  );
}
