import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import "./ContextMenu.css";

/** An item of the menu; `denied` disables it and says why, `before` draws a line above it. */
export type MenuItem = { label: string; run: () => void; denied?: string; danger?: boolean; before?: boolean };

type Props = {
  label: string;
  /** Where the pointer or the focused row opened it, in viewport pixels. */
  at: { x: number; y: number };
  items: MenuItem[];
  /** `refocus` is false when a click outside closes it; an item may still move the focus after it closes. */
  onClose: (refocus: boolean) => void;
};

const STEP: Record<string, (at: number, count: number) => number> = {
  ArrowDown: (at, count) => (at + 1) % count,
  ArrowUp: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

/** A menu of actions at a point: arrows, Home and End move the focus, Enter runs, Escape and Tab close. */
export function ContextMenu({ label, at, items, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    // The top layer keeps it above the panes and their tabs.
    menu.current?.showPopover();
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const outside = (e: PointerEvent) => !menu.current?.contains(e.target as Node) && close.current(false);
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, []);

  // Items arrive as the detail loads, so the menu moves back inside the window as it grows.
  useLayoutEffect(() => {
    const element = menu.current!;
    element.style.left = `${Math.max(0, Math.min(at.x, innerWidth - element.offsetWidth))}px`;
    element.style.top = `${Math.max(0, Math.min(at.y, innerHeight - element.offsetHeight))}px`;
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[e.key];
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    } else if (step) {
      e.preventDefault();
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      all[step(all.indexOf(document.activeElement as HTMLElement), all.length)]?.focus();
    }
  };

  return (
    <div ref={menu} className="menu ctxmenu" popover="manual" role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item) => [
        item.before && <hr key={`${item.label}-line`} />,
        // Keyed by label: items that arrive later must not take over the focused button.
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={item.danger ? "mi danger" : "mi"}
          aria-disabled={!!item.denied || undefined}
          onClick={() => {
            if (item.denied) return;
            onClose(true);
            item.run();
          }}
        >
          <span className="t">{item.label}</span>
          {/* Part of the name, as axe wants the visible text there, so a screen reader reads why with the item. */}
          {item.denied && <> <small>{item.denied}</small></>}
        </button>,
      ])}
    </div>
  );
}
