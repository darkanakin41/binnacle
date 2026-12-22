import type { Command } from "./Palette";

/** What the palette offers on the selected object: the actions of its detail. */
export type DetailActions = { kind: string; commands: Command[] };

/** A button of a detail header, and why it is disabled, if it is. */
export type HeaderAction = { label: string; keys?: string[]; button: HTMLButtonElement; denied?: string; danger: boolean };

// aria-keyshortcuts names the keys in full.
const SHORT: Record<string, string> = { Control: "Ctrl", Escape: "Esc" };
const keysOf = (shortcut: string | null) => shortcut?.split("+").map((key) => SHORT[key] ?? key);

function actionOf(button: HTMLButtonElement): HeaderAction {
  const reason = button.getAttribute("aria-describedby");
  return {
    label: button.textContent?.trim() ?? "",
    keys: keysOf(button.getAttribute("aria-keyshortcuts")),
    button,
    denied: button.disabled ? (reason && document.getElementById(reason)?.textContent) || "Not allowed" : undefined,
    danger: button.classList.contains("danger"),
  };
}

/** The buttons of `part` that a key also runs. */
export const shortcutButtons = (part: Element) => [...part.querySelectorAll<HTMLButtonElement>("button[aria-keyshortcuts]")].map(actionOf);

/**
 * The buttons of the header of `detail`, the one list of the detail's actions, so RBAC, read-only mode and the keys
 * stay as the header has them. The buttons of an access denial below an action are not actions of the object.
 */
export const headerActions = (detail: Element) => [...detail.querySelectorAll<HTMLButtonElement>(".dactions > button")].map(actionOf);

/** The detail of the object `resourceView` names `view`; a namesake in another namespace or cluster is not it. */
export const findDetail = (view: string) => document.querySelector(`section.detail[data-view="${CSS.escape(view)}"]`);

/**
 * Runs the action of `shortcut` of the object `resourceView` names `view`, once the header of its detail offers it. A
 * denied one never runs, as the header says why. The next key or click, or 10 s, gives up on a header still loading.
 */
export function runDetailAction(view: string, shortcut: string) {
  const run = () => {
    const button = findDetail(view)?.querySelector<HTMLButtonElement>(`.dactions > button[aria-keyshortcuts="${shortcut}"]`);
    if (!button) return false;
    button.focus();
    button.click();
    return true;
  };
  if (run()) return;
  const waiting = new AbortController();
  const observer = new MutationObserver(() => run() && waiting.abort());
  observer.observe(document.body, { subtree: true, childList: true });
  waiting.signal.addEventListener("abort", () => observer.disconnect());
  const timer = setTimeout(() => waiting.abort(), 10_000);
  waiting.signal.addEventListener("abort", () => clearTimeout(timer));
  for (const event of ["keydown", "pointerdown"]) window.addEventListener(event, () => waiting.abort(), { capture: true, signal: waiting.signal });
}

/** The enabled actions of the detail that holds the focus, else of the one the active pane shows. */
export function selectedDetailActions(): DetailActions | undefined {
  const detail = document.activeElement?.closest("section.detail") ?? document.querySelector(".dv-active-group section.detail");
  // The detail is labelled "<Kind> <name>".
  const [kind, name] = detail?.getAttribute("aria-label")?.split(" ") ?? [];
  if (!detail || !kind) return undefined;
  return {
    kind: kind.toLowerCase(),
    commands: headerActions(detail)
      .filter((action) => !action.denied)
      .map((action, i) => ({ id: String(i), label: `${action.label}: ${kind.toLowerCase()}/${name}`, keys: action.keys, run: () => action.button.click() })),
  };
}
