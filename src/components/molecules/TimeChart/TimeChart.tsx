import { formatDuration } from "../../../metrics";
import "./TimeChart.css";

export type Line = { label: string; points: [number, number][] };
/** A threshold the lines compare to; each kind has its own dash pattern, so it reads without colour. */
export type Reference = { kind: "limit" | "request" | "allocatable" | "eviction" | "target" | "max" | "min"; value: number; label?: string };
/** When a workload rolled out a revision, in Unix seconds, as src-tauri sends it. */
export type Rollout = { revision: number; at: number };

type Props = {
  title: string;
  /** Unix seconds. */
  start: number;
  end: number;
  /** The time between two points; a longer gap breaks the line. */
  step: number;
  lines: Line[];
  references?: Reference[];
  /** The times of OOM kills, in Unix seconds. */
  kills?: number[];
  /** Oldest first; the ones out of the range are not drawn. */
  rollouts?: Rollout[];
  format: (value: number) => string;
  wide?: boolean;
};

const LINES = [
  ["var(--accent)", ""],
  ["var(--logb)", "3 3"],
  ["var(--logc)", "4 2"],
  ["var(--logd)", "6 2 1 2"],
  ["var(--loge)", "1 2"],
  ["var(--loga)", "8 2"],
];
const REFERENCES: Record<Reference["kind"], [string, string]> = {
  limit: ["var(--fg)", "8 4"],
  allocatable: ["var(--fg)", "8 4"],
  target: ["var(--fg)", "8 4"],
  eviction: ["var(--fail)", "8 4"],
  max: ["var(--pend)", "8 4"],
  request: ["var(--fg2)", "2 3"],
  min: ["var(--fg2)", "2 3"],
};
const LEFT = 40;
const TOP = 10;
/** The room the label of a rollout takes. */
const MARK = 60;

/** The smallest of 1, 2, 2.5 or 5 times a power of ten at or above `value`. */
function ceiling(value: number) {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((nice) => nice >= value)!;
}

/** Lines over time against their references, as the metrics panels draw them. Colours come from the theme tokens. */
export function TimeChart({ title, start, end, step, lines, references = [], kills = [], rollouts = [], format, wide }: Props) {
  const width = wide ? 560 : 280;
  const height = wide ? 130 : 110;
  const right = width - 8;
  const bottom = height - 18;
  const values = [...lines.flatMap(({ points }) => points.map(([, value]) => value)), ...references.map(({ value }) => value)];
  const top = ceiling(Math.max(...values, 0) * 1.05 || 1);
  const x = (time: number) => LEFT + ((time - start) / (end - start || 1)) * (right - LEFT);
  const y = (value: number) => bottom - (value / top) * (bottom - TOP);
  const path = (points: [number, number][]) =>
    points.map(([time, value], i) => `${i === 0 || time - points[i - 1][0] > step * 1.5 ? "M" : "L"}${x(time).toFixed(1)} ${y(value).toFixed(1)}`).join(" ");
  const toNow = Date.now() / 1000 - end < step;
  const ticks = [0, 1 / 3, 2 / 3, 1].map((share) => start + share * (end - start));
  const timeLabel = (time: number) =>
    toNow ? (time === end ? "now" : `-${formatDuration(end - time)}`) : new Date(time * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const first = lines[0]?.points;
  const latest = first?.[first.length - 1]?.[1];
  const area = lines.length === 1 && lines[0].points.length > 1 ? lines[0].points : undefined;

  const marks = rollouts.filter(({ at }) => at >= start && at <= end);
  // A label goes left of its line, else right of it, else only the tooltip names the revision.
  let taken = LEFT;
  const sides = marks.map(({ at }, i) => {
    const [here, next] = [x(at), i + 1 < marks.length ? x(marks[i + 1].at) : right];
    const side = here - taken >= MARK ? "end" : next - here >= MARK ? "start" : undefined;
    taken = side === "start" ? here + MARK : here;
    return side;
  });

  return (
    <section className="chartcard" aria-label={title}>
      <div className="hd">
        <b>{title}</b>
        {latest !== undefined && <span className="now">{format(latest)}</span>}
      </div>
      <svg className="tchart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}, ${format(Math.min(...values))} to ${format(Math.max(...values))}`}>
        {[0, top / 2, top].map((value) => (
          <g key={value}>
            <line className="grid" x1={LEFT} x2={right} y1={y(value)} y2={y(value)} />
            <text x={LEFT - 6} y={y(value) + 3} textAnchor="end">
              {value ? format(value) : "0"}
            </text>
          </g>
        ))}
        {ticks.map((time, i) => (
          <text key={i} x={x(time)} y={height - 4} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
            {timeLabel(time)}
          </text>
        ))}
        {area && <path className="area" d={`${path(area)} L${x(area[area.length - 1][0])} ${bottom} L${x(area[0][0])} ${bottom}Z`} />}
        {lines.map((line, i) => {
          const [colour, dash] = LINES[i % LINES.length];
          return <path key={line.label} className="line" d={path(line.points)} stroke={colour} strokeDasharray={dash} />;
        })}
        {references.map((reference) => {
          const [colour, dash] = REFERENCES[reference.kind];
          return (
            <g key={`${reference.kind} ${reference.label}`} className="reference" style={{ color: colour }}>
              <line x1={LEFT} x2={right} y1={y(reference.value)} y2={y(reference.value)} strokeDasharray={dash} />
              <text x={right - 2} y={y(reference.value) - 3} textAnchor="end">
                {reference.label ?? reference.kind} {format(reference.value)}
              </text>
            </g>
          );
        })}
        {marks.map(({ revision, at }, i) => (
          <g key={revision} className="rollout">
            <title>{`Rollout of revision ${revision}, ${new Date(at * 1000).toLocaleString()}`}</title>
            <line x1={x(at)} x2={x(at)} y1={TOP} y2={bottom} />
            {sides[i] && (
              <text x={x(at) + (sides[i] === "end" ? -4 : 4)} y={bottom - 4} textAnchor={sides[i]}>
                revision {revision}
              </text>
            )}
          </g>
        ))}
        {kills.map((time) => (
          <g key={time} className="kill">
            <line x1={x(time)} x2={x(time)} y1={TOP} y2={bottom} />
            <path d={`M${x(time) - 4} ${TOP - 1} h8 l-4 7z`}>
              <title>OOMKilled</title>
            </path>
          </g>
        ))}
      </svg>
      <div className="legend">
        {lines.map((line, i) => (
          <Key key={line.label} label={line.label} style={LINES[i % LINES.length]} />
        ))}
        {references.map((reference) => (
          <Key key={`${reference.kind} ${reference.label}`} label={reference.label ?? reference.kind} style={REFERENCES[reference.kind]} />
        ))}
        {marks.length > 0 && <Key label="rollout" style={["var(--fg2)", "2 3"]} upright />}
        {kills.length > 0 && (
          <span>
            <svg viewBox="0 0 22 8" aria-hidden="true">
              <path className="killmark" d="M7 0h8l-4 7z" />
            </svg>
            OOMKilled
          </span>
        )}
      </div>
    </section>
  );
}

function Key({ label, style: [colour, dash], upright }: { label: string; style: string[]; upright?: boolean }) {
  return (
    <span>
      <svg viewBox="0 0 22 8" aria-hidden="true">
        <line {...(upright ? { x1: 11, x2: 11, y1: 0, y2: 8 } : { x1: 0, x2: 22, y1: 4, y2: 4 })} stroke={colour} strokeWidth="2" strokeDasharray={dash} />
      </svg>
      {label}
    </span>
  );
}
