import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Environment } from "../../../clusters";
import type { Status } from "../../../theme/status";
import { Button } from "../../atoms/Button/Button";
import { EnvTag } from "../../atoms/EnvTag/EnvTag";
import { Kbd } from "../../atoms/Kbd/Kbd";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./CommandPalette.css";

export type PaletteItem = {
  id: string;
  label: string;
  detail?: string;
  icon?: ReactNode;
  health?: { status: Status; text: string };
  /** Shown as its environment tag, or by name when it has no environment. */
  cluster?: { name: string; environment: Environment };
  keys?: string[];
};
export type PaletteGroup = { title: string; items: PaletteItem[] };

type Props = {
  open: boolean;
  value: string;
  onChange: (value: string) => void;
  groups: PaletteGroup[];
  /** The part of the labels to emphasise: the searched text. */
  highlight?: string;
  /** Where the search runs, such as "in all clusters". */
  scope?: string;
  /** The kinds the search covers, in a sentence. */
  covered?: string;
  /** Searches more than `covered`. */
  widen?: { label: string; run: () => void };
  busy?: boolean;
  error?: string;
  onPick: (item: PaletteItem) => void;
  onClose: () => void;
};

function Label({ text, highlight }: { text: string; highlight?: string }) {
  const at = highlight ? text.toLowerCase().indexOf(highlight.toLowerCase()) : -1;
  if (!highlight || at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <em>{text.slice(at, at + highlight.length)}</em>
      {text.slice(at + highlight.length)}
    </>
  );
}

export function CommandPalette({ open, value, onChange, groups, highlight, scope, covered, widen, busy, error, onPick, onClose }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(0);
  const items = groups.flatMap((group) => group.items);
  const current = Math.min(active, items.length - 1);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      input.current?.focus();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [value]);

  useEffect(() => {
    document.getElementById(`${id}-${current}`)?.scrollIntoView({ block: "nearest" });
  }, [id, current]);

  const pick = (item: PaletteItem) => {
    // Closed before the pick runs, so the focus the dialog gives back does not undo where the pick moves it.
    dialog.current?.close();
    onPick(item);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && items.length > 0) {
      event.preventDefault();
      setActive((current + move + items.length) % items.length);
    } else if (event.key === "Enter" && items[current]) {
      event.preventDefault();
      pick(items[current]);
    }
  };

  let index = 0;
  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Command palette"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog itself.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pal-q">
        <svg className="ico" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
          <circle cx="7" cy="7" r="4.5" />
          <path d="m10.4 10.4 3.4 3.4" />
        </svg>
        <input
          ref={input}
          role="combobox"
          aria-label="Search or run a command"
          aria-expanded={items.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={items.length > 0 ? `${id}-${current}` : undefined}
          aria-autocomplete="list"
          placeholder="Search objects, kinds and commands"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {scope && <span className="pal-scope">{scope}</span>}
      </div>
      <div id={`${id}-list`} role="listbox" aria-label="Results" aria-busy={busy || undefined} className="pal-list">
        {groups.map(
          (group, g) =>
            group.items.length > 0 && (
              <div key={group.title} role="group" aria-labelledby={`${id}-g${g}`} className="pal-grp">
                <div id={`${id}-g${g}`} className="pal-gl">
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const at = index++;
                  return (
                    <div
                      key={item.id}
                      id={`${id}-${at}`}
                      role="option"
                      aria-selected={at === current}
                      className="pal-it"
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => pick(item)}
                    >
                      <span className="pal-icon">{item.icon}</span>
                      <span className="pal-t">
                        <Label text={item.label} highlight={highlight} />
                        {item.detail && <small>{item.detail}</small>}
                      </span>
                      <span className="pal-meta">
                        {item.health && (
                          <span className="pal-st">
                            <StatusIcon status={item.health.status} small />
                            {item.health.text}
                          </span>
                        )}
                        {item.cluster &&
                          (item.cluster.environment === "none" ? <span>{item.cluster.name}</span> : <EnvTag environment={item.cluster.environment} />)}
                        {item.keys?.map((key) => <Kbd key={key}>{key}</Kbd>)}
                      </span>
                    </div>
                  );
                })}
              </div>
            ),
        )}
      </div>
      {error ? (
        <p className="pal-note" role="alert">
          {error}
        </p>
      ) : (
        items.length === 0 && <p className="pal-note">{busy ? "Searching..." : value.trim() ? "Nothing matches." : "Type to search."}</p>
      )}
      <div className="pal-foot">
        {covered && (
          <span className="pal-covered" role="status">
            {covered}
          </span>
        )}
        {widen && (
          <Button
            size="sm"
            onClick={() => {
              widen.run();
              input.current?.focus();
            }}
          >
            {widen.label}
          </Button>
        )}
        {!covered && (
          <>
            <span>Narrow the search:</span>
            <span>
              <span className="mono">:</span>kind <span className="mono">@</span>cluster <span className="mono">ns:</span>namespace{" "}
              <span className="mono">&gt;</span>command
            </span>
          </>
        )}
      </div>
    </dialog>
  );
}
