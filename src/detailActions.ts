import type { Command } from "./Palette";

/** What the palette offers on the selected object: the actions of its detail. */
export type DetailActions = { kind: string; commands: Command[] };

// aria-keyshortcuts names Ctrl "Control".
const keysOf = (shortcut: string | null) => shortcut?.split("+").map((key) => (key === "Control" ? "Ctrl" : key));

/**
 * The actions of the detail that holds the focus, else of the one the active pane shows. They are the enabled buttons
 * of its header, the one list of the detail's actions, so RBAC, read-only mode and the key hints stay as the header has them.
 */
export function selectedDetailActions(): DetailActions | undefined {
  const detail = document.activeElement?.closest("section.detail") ?? document.querySelector(".dv-active-group section.detail");
  // The detail is labelled "<Kind> <name>".
  const [kind, name] = detail?.getAttribute("aria-label")?.split(" ") ?? [];
  if (!detail || !kind) return undefined;
  const buttons = [...detail.querySelectorAll<HTMLButtonElement>(".dactions button:not(:disabled)")];
  return {
    kind: kind.toLowerCase(),
    commands: buttons.map((button, i) => {
      const verb = [...button.childNodes]
        .filter((node) => !(node instanceof Element && node.matches("kbd")))
        .map((node) => node.textContent)
        .join("")
        .trim();
      return { id: String(i), label: `${verb}: ${kind.toLowerCase()}/${name}`, keys: keysOf(button.getAttribute("aria-keyshortcuts")), run: () => button.click() };
    }),
  };
}
