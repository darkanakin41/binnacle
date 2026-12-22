import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../../atoms/Button/Button";
import { Kbd } from "../../atoms/Kbd/Kbd";
import type { ShortcutGroup } from "../../../keyboard/keys";
import "./KeyboardMap.css";

type Props = { groups: ShortcutGroup[]; onClose?: () => void; children?: ReactNode };

/** Without `onClose`, a page of the settings rather than an overlay, with no Close button. */
export function KeyboardMap({ groups, onClose, children }: Props) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // Focus moves to the map when it opens, so a screen reader announces it and arrow keys scroll it.
  // It gives the focus back when it closes, unless something else took it.
  const [before] = useState(() => document.activeElement);
  useEffect(() => {
    heading.current?.focus();
    return () => {
      if (before instanceof HTMLElement && document.activeElement === document.body) before.focus();
    };
  }, [before]);

  return (
    <section className="kmap" aria-labelledby={id}>
      <div className="kmap-head">
        <h1 id={id} ref={heading} tabIndex={-1}>
          Keyboard map
        </h1>
        {onClose && (
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close keyboard map">
            Close
          </Button>
        )}
      </div>
      {children}
      <div className="kmap-groups">
        {groups.map(({ title, shortcuts }) => (
          <section key={title} className="kmap-group" aria-label={title}>
            <h2>{title}</h2>
            <dl>
              {shortcuts.map(({ keys, label }) => (
                <div key={label}>
                  <dt>
                    {keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </section>
  );
}
