import type { ReactNode } from "react";
import { STATUS, type Status } from "../../../theme/status";
import "./Pill.css";

// The text defaults to the status label, so the colour is never the only cue.
export function Pill({ status, children }: { status: Status; children?: ReactNode }) {
  return (
    <span className={`pill ${status}`}>
      <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true">
        {STATUS[status].shape}
      </svg>
      {children ?? STATUS[status].label}
    </span>
  );
}
