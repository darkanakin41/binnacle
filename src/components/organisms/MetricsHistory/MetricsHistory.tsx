import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Drawn, Fix, Panel, Problem, TopPod } from "../../../history";
import { duration, formatCpu, formatDuration, formatMemory, PRESETS, spanOf, type Span, type TimeRange } from "../../../metrics";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { Button } from "../../atoms/Button/Button";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { TimeChart, type Rollout } from "../../molecules/TimeChart/TimeChart";
import { Section } from "../ResourceDetail/Section";
import "./MetricsHistory.css";

/** A query that has not answered by then is cancelled. */
export const TIMEOUT_MS = 10_000;
const TOP_PODS = 8;

type Props = {
  panels: Panel[];
  /** What answers the queries, such as `Prometheus monitoring/prometheus`. */
  source: string;
  /** The live view; with it, the range bar offers Live. */
  live?: ReactNode;
  /** The top pods of a node. */
  pods?: ((span: Span, signal: AbortSignal) => Promise<TopPod[]>) | Problem;
  /** The rollouts to mark on the charts, read again with each range. */
  rollouts?: () => Promise<Rollout[]>;
  /** Shown after the charts, such as the pressure of a node. */
  children?: ReactNode;
  initialRange?: TimeRange;
  /** Opens the section of the cluster's settings a problem's fix names. */
  onSettings?: OnSettings;
};
type OnSettings = (section: Extract<Fix, { settings: unknown }>["settings"]) => void;

const toInput = (seconds: number) => new Date(seconds * 1000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const fromInput = (value: string) => new Date(value).getTime() / 1000;

/** The history of a pod, a node or an HPA over a time range, a chart per panel, each queried once it scrolls into view. */
export function MetricsHistory({ panels, source, live, pods, rollouts, children, initialRange = { last: 3600 }, onSettings }: Props) {
  const [range, setRange] = useState<TimeRange>(initialRange);
  const [mode, setMode] = useState<string>(PRESETS.find((preset) => "last" in initialRange && preset.last === initialRange.last)?.label ?? "custom");
  const [custom, setCustom] = useState(() => ({ start: toInput(Date.now() / 1000 - 3600), end: toInput(Date.now() / 1000) }));

  const [marks, setMarks] = useState<Rollout[]>([]);

  useEffect(() => {
    let current = true;
    // Without the right to read the workload, the charts only lack their marks.
    rollouts?.().then((read) => current && setMarks(read), () => {});
    return () => {
      current = false;
    };
  }, [JSON.stringify(range)]);

  const choose = (value: string) => {
    setMode(value);
    const preset = PRESETS.find(({ label }) => label === value);
    if (preset) setRange({ last: preset.last });
  };
  const apply = (e: FormEvent) => {
    e.preventDefault();
    setRange({ start: fromInput(custom.start), end: fromInput(custom.end) });
  };
  const shorter = "last" in range ? [...PRESETS].reverse().find(({ last }) => last < range.last) : undefined;
  const options = [...PRESETS.map(({ label }) => ({ value: label, label })), { value: "custom", label: "Custom..." }, ...(live ? [{ value: "live", label: "Live" }] : [])];

  return (
    <div className="dbody" tabIndex={0}>
      <div className="rangebar">
        <Segmented label="Time range" options={options} value={mode} onChange={choose} />
        <span className="faint">{source}</span>
      </div>
      {mode === "custom" && (
        <form className="rangebar" aria-label="Custom range" onSubmit={apply}>
          <label>
            From <input type="datetime-local" className="input" value={custom.start} onChange={(e) => setCustom({ ...custom, start: e.target.value })} required />
          </label>
          <label>
            To <input type="datetime-local" className="input" value={custom.end} onChange={(e) => setCustom({ ...custom, end: e.target.value })} required />
          </label>
          <Button size="sm" type="submit" disabled={!(fromInput(custom.start) < fromInput(custom.end))}>
            Show
          </Button>
        </form>
      )}
      {mode === "live" ? (
        live
      ) : (
        <>
          <div className="history-panels">
            {panels.map((panel) => (
              <PanelView key={panel.id} panel={panel} range={range} rollouts={marks} onShorter={shorter && (() => choose(shorter.label))} shorter={shorter?.label} onSettings={onSettings} />
            ))}
          </div>
          {children}
          {pods && <TopPods pods={pods} range={range} onSettings={onSettings} />}
        </>
      )}
    </div>
  );
}

type Loaded<T> = { data?: T; span?: Span; problem?: Problem; timedOut?: boolean };

/** Runs `load` once the element is in view and again on each range, cancelling the previous run and any run past TIMEOUT_MS. */
function useLoad<T>(load: ((span: Span, signal: AbortSignal) => Promise<T>) | Problem, range: TimeRange, empty: (data: T) => boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState<Loaded<T>>({});
  const latest = useRef({ load, empty });
  latest.current = { load, empty };
  const runnable = typeof load === "function";

  useEffect(() => {
    const element = ref.current;
    if (!element || visible) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setVisible(true));
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    const { load, empty } = latest.current;
    if (!visible || typeof load !== "function") return;
    const span = spanOf(range, ref.current?.clientWidth || 560);
    const abort = new AbortController();
    setLoaded({ span });
    const timer = setTimeout(() => {
      abort.abort();
      setLoaded({ span, timedOut: true });
    }, TIMEOUT_MS);
    load(span, abort.signal).then(
      (data) => !abort.signal.aborted && setLoaded(empty(data) ? { span, problem: emptyProblem(span) } : { span, data }),
      (problem: Problem) => !abort.signal.aborted && setLoaded({ span, problem }),
    ).finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [visible, runnable, JSON.stringify(range)]);

  return { ref, loaded: typeof load === "function" ? loaded : { problem: load } };
}

const emptyProblem = (span: Span): Problem => ({
  tone: "unk",
  title: "No data in this range",
  text: `The source has no samples for this object over the ${formatDuration(span.end - span.start)} shown. A new object has none until its first scrapes; try a longer range.`,
});

const timeoutProblem = (span: Span): Problem => ({
  tone: "pend",
  title: `Query cancelled after ${TIMEOUT_MS / 1000} s`,
  text: `This range at a ${duration(span.step)} step is too heavy for the source; try a shorter one.`,
});

const noPoints = ({ lines }: Drawn) => lines.every(({ points }) => points.length === 0);

function PanelView({ panel, range, rollouts, onShorter, shorter, onSettings }: { panel: Panel; range: TimeRange; rollouts: Rollout[]; onShorter?: () => void; shorter?: string; onSettings?: OnSettings }) {
  const { ref, loaded } = useLoad(panel.load, range, noPoints);
  const { data, span, problem, timedOut } = loaded;
  return (
    <div ref={ref} className={panel.wide ? "wide" : undefined}>
      {data && span ? (
        <TimeChart title={panel.title} {...span} lines={data.lines.filter(({ points }) => points.length > 0)} kills={data.kills} rollouts={rollouts} references={panel.references} format={panel.format} wide={panel.wide} />
      ) : timedOut && span ? (
        <ProblemCard
          title={panel.title}
          problem={timeoutProblem(span)}
          action={onShorter && <Button size="sm" onClick={onShorter}>{`Try ${shorter}`}</Button>}
        />
      ) : problem ? (
        <ProblemCard title={panel.title} problem={problem} onSettings={onSettings} />
      ) : (
        <section className="chartcard" aria-label={panel.title} aria-busy="true">
          <div className="hd">
            <b>{panel.title}</b>
          </div>
          <p className="faint state-text">Querying...</p>
        </section>
      )}
    </div>
  );
}

export function ProblemCard({ title, problem, action, onSettings }: { title: string; problem: Problem; action?: ReactNode; onSettings?: OnSettings }) {
  const [copied, setCopied] = useState<string>();
  const fixes = (problem.fixes ?? []).filter((fix) => "copy" in fix || onSettings);
  const run = (fix: Fix) =>
    "copy" in fix
      ? navigator.clipboard.writeText(fix.copy).then(
          () => setCopied(`${fix.label.replace(/^Copy (.)/, (_, first: string) => first.toUpperCase())} copied`),
          () => setCopied("Copy failed"),
        )
      : onSettings?.(fix.settings);
  return (
    <section className="chartcard state-panel" aria-label={title}>
      <div className="hd">
        <b>{title}</b>
      </div>
      <div className="sp">
        <StatusIcon status={problem.tone} />
        <div>
          <strong>{problem.title}</strong>
          <p>{problem.text}</p>
          {(action || fixes.length > 0) && (
            <div className="acts">
              {fixes.map((fix) => (
                <Button key={fix.label} size="sm" onClick={() => run(fix)}>
                  {fix.label}
                </Button>
              ))}
              {action}
              {copied && (
                <span className="faint" role="status">
                  {copied}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function TopPods({ pods, range, onSettings }: { pods: NonNullable<Props["pods"]>; range: TimeRange; onSettings?: OnSettings }) {
  // The last sample is all the table reads, so it asks for the last few minutes of the range only.
  const recent: TimeRange = "last" in range ? { last: 300 } : { start: range.end - 300, end: range.end };
  const { ref, loaded } = useLoad(pods, recent, (found) => found.length === 0);
  return (
    <div ref={ref}>
      {loaded.data ? (
        <Section title="Top pods, by memory">
          <table className="captable" aria-label="Top pods">
            <thead>
              <tr>
                <th scope="col">Pod</th>
                <th scope="col">CPU</th>
                <th scope="col">Memory</th>
              </tr>
            </thead>
            <tbody>
              {loaded.data.slice(0, TOP_PODS).map(({ namespace, pod, cpu, memory }) => (
                <tr key={`${namespace}/${pod}`}>
                  <th scope="row">
                    <span className="faint">{namespace}/</span>
                    {pod}
                  </th>
                  <td>{cpu === undefined ? "-" : formatCpu(cpu)}</td>
                  <td>{formatMemory(memory)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : (
        (loaded.problem || loaded.timedOut) && <ProblemCard title="Top pods" problem={loaded.problem ?? timeoutProblem(loaded.span!)} onSettings={onSettings} />
      )}
    </div>
  );
}

type Condition = { type: string; status: string; message?: string };
const PRESSURES = ["MemoryPressure", "DiskPressure", "PIDPressure"];

/** The pressure conditions of a node, each a cause of eviction while True. */
export function Pressure({ conditions = [] }: { conditions?: Condition[] }) {
  const shown = conditions.filter(({ type }) => PRESSURES.includes(type));
  return (
    shown.length > 0 && (
      <Section title="Pressure">
        <table className="captable" aria-label="Pressure">
          <tbody>
            {shown.map(({ type, status, message }) => (
              <tr key={type}>
                <th scope="row">
                  <StatusIcon status={status === "False" ? "ok" : status === "True" ? "fail" : "unk"} small />
                  {type}
                </th>
                <td className="mono">{status}</td>
                <td>{message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    )
  );
}
