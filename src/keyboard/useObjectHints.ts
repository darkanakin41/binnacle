import { useEffect, useState } from "react";
import { shortcutButtons } from "../detailActions";
import { LIST_HINTS, MOVE_HINT, OPEN_HINT, ROW_ACTIONS, SEARCH_HINT, TABS_HINT, type Shortcut } from "./keys";

/** What the focus can be on: a list, a detail, or an edit of the YAML, whose `data-keys` parts hold the buttons a key also runs. */
const OBJECT = '[data-region="edit"], section.detail, .rlist, .pfw';

function hintsOf(focused: Element, object: Element): Shortcut[] {
  const row = focused.closest("tr[aria-rowindex]");
  const rowKeys = row?.getAttribute("aria-keyshortcuts")?.split(" ") ?? [];
  const list = object.matches(".rlist");
  const buttons = [...object.querySelectorAll("[data-keys]")].flatMap(shortcutButtons).filter((action) => !action.denied);
  const hints = [
    ...ROW_ACTIONS.filter(({ keys: [key] }) => rowKeys.includes(key)),
    ...buttons.flatMap(({ keys, label }) => (keys ? [{ keys, label }] : [])),
    ...(row && list ? [OPEN_HINT] : []),
    ...(row ? [MOVE_HINT] : []),
    ...(focused.closest('[role="tablist"]') ? [TABS_HINT] : []),
    ...(focused.closest(".cm-content") ? [SEARCH_HINT] : []),
    ...(list ? LIST_HINTS : []),
  ];
  // The way out comes last, as in the other regions.
  const out = ({ keys }: Shortcut) => Number(keys[0] === "Esc");
  return hints.sort((a, b) => out(a) - out(b));
}

/**
 * The keys that work on the focused object: those its row or its buttons name in `aria-keyshortcuts`. So the hints
 * follow the kind, RBAC and read-only mode as the buttons do, also when an access review answers later.
 */
export function useObjectHints(): Shortcut[] {
  const [hints, setHints] = useState<Shortcut[]>([]);

  useEffect(() => {
    const read = () => {
      observer.disconnect();
      const focused = document.activeElement;
      const object = focused?.closest(OBJECT);
      const next = focused && object ? hintsOf(focused, object) : [];
      setHints((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
      if (!focused || !object) return;
      // Only the row and the parts with keys: rows, log lines and the editor change too often to watch.
      observer.observe(object, { childList: true });
      const row = focused.closest("tr[aria-rowindex]");
      if (row) observer.observe(row, { attributeFilter: ["aria-keyshortcuts"] });
      for (const part of object.querySelectorAll("[data-keys]")) observer.observe(part, { subtree: true, childList: true, characterData: true, attributeFilter: ["disabled"] });
    };
    const observer = new MutationObserver(read);
    document.addEventListener("focusin", read);
    return () => {
      document.removeEventListener("focusin", read);
      observer.disconnect();
    };
  }, []);

  return hints;
}
