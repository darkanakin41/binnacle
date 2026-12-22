import { useEffect, useRef } from "react";

/**
 * A chip that opens its menu as a popover under it, also with Ctrl Shift `key` from anywhere, if any. The menu takes the
 * focus when it opens. Give `chip` and `menu` to the elements, and call `place` when the chip is clicked. The menu starts
 * at the left edge of the chip, or with `end`, ends at its right one.
 */
export function usePicker(key?: string, end = false) {
  const chip = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || e.key.toLowerCase() !== key) return;
      e.preventDefault();
      chip.current?.click();
    };
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === "open") menu.current?.querySelector<HTMLElement>("input, button, select")?.focus();
    };
    const popover = menu.current;
    window.addEventListener("keydown", onKey);
    popover?.addEventListener("toggle", onToggle);
    return () => {
      window.removeEventListener("keydown", onKey);
      popover?.removeEventListener("toggle", onToggle);
    };
  }, [key]);

  const place = () => {
    const { bottom, left, right } = chip.current!.getBoundingClientRect();
    menu.current?.style.setProperty("top", `${bottom + 4}px`);
    menu.current?.style.setProperty("left", end ? "auto" : `${left}px`);
    if (end) menu.current?.style.setProperty("right", `${document.documentElement.clientWidth - right}px`);
  };

  return { chip, menu, place, close: () => menu.current?.hidePopover() };
}
