import type { Command } from "./Palette";

/** What the palette offers on the selected object: the actions of its detail. */
export type DetailActions = { kind: string; commands: Command[] };

/** A button of a detail header: its label without the key hint, and why it is disabled, if it is. */
export type HeaderAction = { label: string; keys?: string[]; button: HTMLButtonElement; denied?: string; danger: boolean };

// aria-keyshortcuts names Ctrl "Control".
const keysOf = (shortcut: string | null) => shortcut?.split("+").map((key) => (key === "Control" ? "Ctrl" : key));

/**
 * The buttons of the header of `detail`, the one list of the detail's actions, so RBAC, read-only mode and the key hints
 * stay as the header has them. The buttons of an access denial below an action are not actions of the object.
 */
export function headerActions(detail: Element): HeaderAction[] {
  return [...detail.querySelectorAll<HTMLButtonElement>(".dactions > button")].map((button) => {
    const reason = button.getAttribute("aria-describedby");
    return {
      label: [...button.childNodes]
        .filter((node) => !(node instanceof Element && node.matches("kbd")))
        .map((node) => node.textContent)
        .join("")
        .trim(),
      keys: keysOf(button.getAttribute("aria-keyshortcuts")),
      button,
      denied: button.disabled ? (reason && document.getElementById(reason)?.textContent) || "Not allowed" : undefined,
      danger: button.classList.contains("danger"),
    };
  });
}

/** The detail labelled "<Kind> <name>", the one in the active pane first. */
export const findDetail = (label: string) =>
  document.querySelector(`.dv-active-group section.detail[aria-label="${CSS.escape(label)}"]`) ?? document.querySelector(`section.detail[aria-label="${CSS.escape(label)}"]`);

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
