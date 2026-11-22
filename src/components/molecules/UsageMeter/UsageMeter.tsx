import "./UsageMeter.css";

type Props = {
  /** Undefined without metrics. */
  value?: number;
  /** Null or undefined without a limit. */
  limit?: number | null;
  format: (value: number) => string;
};

/** A list cell: the use, a small bar and its % of the limit; amber from 80 %, red from 95 %, a dashed bar without a limit. */
export function UsageMeter({ value, limit, format }: Props) {
  if (value === undefined) {
    return (
      <span className="usage none" title="No metrics">
        {"—"}
      </span>
    );
  }
  const shown = format(value);
  if (!limit) {
    return (
      <span className="usage" title={`${shown}, no limit set`}>
        <span className="v">{shown}</span>
        <span className="b nolimit" />
        <span className="p" />
      </span>
    );
  }
  const percent = Math.round((value / limit) * 100);
  const level = percent >= 95 ? " hot" : percent >= 80 ? " warn" : "";
  return (
    <span className={`usage${level}`} title={`${shown}, ${percent}% of ${format(limit)}`}>
      <span className="v">{shown}</span>
      <span className="b">
        <i style={{ width: `${Math.min(percent, 100)}%` }} />
      </span>
      <span className="p">{percent}%</span>
    </span>
  );
}
