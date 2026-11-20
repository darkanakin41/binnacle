import type { KeyboardEvent } from "react";
import { STATUS, type Status } from "../../../theme/status";
import { THEMES, type Theme } from "../../../theme/theme";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./ThemePicker.css";

const ROWS: [Status, string][] = [
  ["ok", "traefik"],
  ["pend", "plex"],
  ["fail", "open-webui"],
];

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

// A miniature window drawn in the scheme it previews, nested schemes redeclare every token.
function Preview({ scheme }: { scheme: string }) {
  return (
    <div className="mini-prev" data-scheme={scheme}>
      <div className="mt">
        <span className="on">homelab</span>
        <span className="pt">
          <i>PROD</i>
        </span>
      </div>
      {ROWS.map(([status, name], i) => (
        <div key={status} className={i === 0 ? "mr sel" : "mr"}>
          <span className="st">
            <StatusIcon status={status} small />
            {STATUS[status].label}
          </span>
          <span className="nm">{name}</span>
        </div>
      ))}
    </div>
  );
}

type Props = { value: Theme; onChange: (theme: Theme) => void };

// A radio group: arrow keys move between themes and apply them, as native radios do.
export function ThemePicker({ value, onChange }: Props) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (THEMES.findIndex((t) => t.id === value) + step + THEMES.length) % THEMES.length;
    onChange(THEMES[next].id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next].focus();
  };

  return (
    <div className="themes" role="radiogroup" aria-label="Theme" onKeyDown={onKeyDown}>
      {THEMES.map((t) => (
        <button
          key={t.id}
          type="button"
          className="topt"
          role="radio"
          aria-checked={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
        >
          <div className={t.id === "system" ? "prev split" : "prev"} aria-hidden="true">
            {t.id === "system" ? (
              <>
                <Preview scheme="compass-dark" />
                <Preview scheme="compass-light" />
              </>
            ) : (
              <Preview scheme={t.id} />
            )}
          </div>
          <span className="cap">
            <span className="radio" />
            <b>{t.label}</b>
            {"tag" in t && <span className="tag">{t.tag}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}
