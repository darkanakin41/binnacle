import type { ReactNode } from "react";
import { Kbd } from "../../atoms/Kbd/Kbd";
import type { Shortcut } from "../../../keyboard/keys";
import "./StatusBar.css";

/** The one place that shows shortcut hints, for the focused area. The hints take no focus; a notice, such as an update, may. */
export function StatusBar({ hints, notice }: { hints: Shortcut[]; notice?: ReactNode }) {
  return (
    <footer className="statusbar">
      {/* First, so hints that overflow the bar never clip it. */}
      {notice}
      {hints.map(({ keys, label }) => (
        <span key={`${keys.join("+")} ${label}`} className="hint">
          {keys.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}
          {label}
        </span>
      ))}
    </footer>
  );
}
