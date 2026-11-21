import { Kbd } from "../../atoms/Kbd/Kbd";
import type { Shortcut } from "../../../keyboard/keys";
import "./StatusBar.css";

/** The one place that shows shortcut hints, for the focused area. It takes no focus. */
export function StatusBar({ hints }: { hints: Shortcut[] }) {
  return (
    <footer className="statusbar">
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
