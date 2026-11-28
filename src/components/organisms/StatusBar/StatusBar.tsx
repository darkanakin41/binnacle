import type { ReactNode } from "react";
import { Button } from "../../atoms/Button/Button";
import { Kbd } from "../../atoms/Kbd/Kbd";
import type { Shortcut } from "../../../keyboard/keys";
import "./StatusBar.css";

type Props = {
  hints: Shortcut[];
  notice?: ReactNode;
  /** Unknown until the app has read it. */
  version?: string;
  onChangelog: () => void;
  onCheckUpdates: () => void;
};

/** The one place that shows shortcut hints, for the focused area, and the running version. The hints take no focus; a notice, such as an update, and the version controls may. */
export function StatusBar({ hints, notice, version, onChangelog, onCheckUpdates }: Props) {
  return (
    <footer className="statusbar">
      {notice}
      {/* Only the hints shrink, so overflowing ones never clip the notice or the version. */}
      <span className="hints">
        {hints.map(({ keys, label }) => (
          <span key={`${keys.join("+")} ${label}`} className="hint">
            {keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
            {label}
          </span>
        ))}
      </span>
      {version && (
        <Button size="sm" variant="ghost" aria-label={`Binnacle v${version}, show the changelog`} onClick={onChangelog}>
          v{version}
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={onCheckUpdates}>
        Check for updates
      </Button>
    </footer>
  );
}
