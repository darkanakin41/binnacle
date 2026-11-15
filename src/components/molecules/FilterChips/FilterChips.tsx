import type { Status } from "../../../theme/status";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./FilterChips.css";

export type FilterChip = { value: string; label: string; count?: number; status?: Status; disabled?: boolean };

type Props = { label: string; options: FilterChip[]; value: string; onChange: (value: string) => void };

// One chip is pressed at a time; pressing another one replaces it.
export function FilterChips({ label, options, value, onChange }: Props) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
        >
          {o.status && <StatusIcon status={o.status} small />}
          {o.label}
          {o.count !== undefined && <> <span className="n">{o.count}</span></>}
        </button>
      ))}
    </div>
  );
}
