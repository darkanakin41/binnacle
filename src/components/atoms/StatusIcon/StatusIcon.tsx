import { STATUS, type Status } from "../../../theme/status";

// With a label the icon is the only carrier of the status; without one, nearby text names it.
export function StatusIcon({ status, label, small }: { status: Status; label?: string; small?: boolean }) {
  return (
    <svg
      className={small ? "ico sm" : "ico"}
      viewBox="0 0 16 16"
      style={{ color: STATUS[status].color }}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {STATUS[status].shape}
    </svg>
  );
}
