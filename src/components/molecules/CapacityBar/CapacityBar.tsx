import type { Capacity } from "../../../overview";
import "./CapacityBar.css";

const share = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0);

type Props = { label: string; capacity: Capacity; format: (value: number) => string; unit: string };

/** The use, the requests and the allocatable of one resource: a solid bar for the use inside a dashed one for the requests. */
export function CapacityBar({ label, capacity, format, unit }: Props) {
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
