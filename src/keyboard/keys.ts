// The keyboard model of the "Focus order" and "Keyboard map" prototypes.

/** The focus regions, in F6 order. A region joins the cycle when an element with `data-region="<id>"` is mounted. */
export const REGIONS = ["cluster-tabs", "search", "context", "sidebar", "list-toolbar", "list", "logs", "detail-actions", "detail", "edit", "terminal"] as const;
export type Region = (typeof REGIONS)[number];

export type Shortcut = { keys: string[]; label: string };
export type ShortcutGroup = { title: string; shortcuts: Shortcut[] };

/** The keys that act on a list row or, opening it, on its object, which the row names in `aria-keyshortcuts` when they apply. */
export const ROW_ACTIONS: Shortcut[] = [
  { keys: ["l"], label: "Logs" },
  { keys: ["s"], label: "Shell" },
  { keys: ["e"], label: "Edit YAML" },
  { keys: ["x"], label: "Select" },
];
export const MOVE_HINT: Shortcut = { keys: ["j", "k"], label: "Move" };
export const OPEN_HINT: Shortcut = { keys: ["Enter"], label: "Open" };
export const LIST_HINTS: Shortcut[] = [
  { keys: ["/"], label: "Filter" },
  { keys: ["Esc"], label: "Close detail, clear filter" },
];
export const TABS_HINT: Shortcut = { keys: ["Left", "Right"], label: "Switch view" };
export const SEARCH_HINT: Shortcut = { keys: ["Ctrl", "F"], label: "Search the YAML" };

/** Shown in the status bar after the hints of the focused region. */
export const ANYWHERE: Shortcut[] = [
  { keys: ["Ctrl", "K"], label: "Search" },
  { keys: ["F6"], label: "Next area" },
  { keys: ["?"], label: "All keys" },
];

export const PALETTE_HINTS: Shortcut[] = [
  { keys: ["Up", "Down"], label: "Move" },
  { keys: ["Enter"], label: "Open or run" },
  { keys: ["Esc"], label: "Close" },
];

/** What a region always offers; the hints of the focused object, see useObjectHints, come before. */
export const REGION_HINTS: Partial<Record<Region, Shortcut[]>> = {
  "cluster-tabs": [
    { keys: ["Left", "Right"], label: "Switch cluster" },
    { keys: ["Ctrl", "0"], label: "Home" },
    { keys: ["Ctrl", "1-9"], label: "Cluster tab" },
  ],
  context: [
    { keys: ["Left", "Right"], label: "Move between pickers" },
    { keys: ["Enter"], label: "Open" },
  ],
  sidebar: [
    { keys: [":"], label: "Go to kind" },
    { keys: ["Ctrl", "B"], label: "Collapse" },
    { keys: ["Esc"], label: "Back to the list" },
  ],
  "list-toolbar": [{ keys: ["Esc"], label: "Clear filter" }],
  logs: [
    { keys: ["n", "N"], label: "Next match" },
    { keys: ["Esc"], label: "Clear search" },
    { keys: ["End"], label: "Follow" },
    { keys: ["w"], label: "Wrap" },
    { keys: ["o"], label: "Open JSON" },
  ],
  detail: [{ keys: ["Esc"], label: "Back to the list" }],
  terminal: [
    { keys: ["Alt", "1-9"], label: "To the shell, not to a layout" },
    { keys: ["F6"], label: "Leave the terminal" },
  ],
};

/** Only the keys the app handles today; add a key here when its handler lands. */
export const KEYMAP: ShortcutGroup[] = [
  {
    title: "Anywhere",
    shortcuts: [
      { keys: ["Ctrl", "K"], label: "Search resources or run a command" },
      { keys: ["F6"], label: "Next area" },
      { keys: ["Shift", "F6"], label: "Previous area" },
      { keys: ["Tab"], label: "Next control in the area" },
      { keys: ["Esc"], label: "Back to the list" },
      { keys: [":"], label: "Go to kind" },
      { keys: ["?"], label: "Show or hide all keys" },
      { keys: ["Ctrl", ","], label: "Open settings" },
    ],
  },
  {
    title: "Context bar",
    shortcuts: [
      { keys: ["Ctrl", "Shift", "N"], label: "Choose the namespace of every list" },
      { keys: ["Ctrl", "Shift", "A"], label: "Choose who the cluster acts as" },
      { keys: ["Ctrl", "Shift", "L"], label: "Switch or save a layout" },
      { keys: ["Left", "Right"], label: "Move between the pickers" },
    ],
  },
  {
    title: "Sidebar",
    shortcuts: [
      { keys: ["Ctrl", "B"], label: "Collapse or expand the sidebar" },
      { keys: ["Up", "Down"], label: "In Go to kind: move through the matches" },
      { keys: ["Enter"], label: "In Go to kind: open the match" },
    ],
  },
  {
    title: "Command palette",
    shortcuts: [
      { keys: [":"], label: "Before a kind: search only that kind" },
      { keys: ["@"], label: "Before a cluster: search only that cluster" },
      { keys: ["ns:"], label: "Before a namespace: search only that namespace" },
      { keys: [">"], label: "First: run a command" },
      { keys: ["Up", "Down"], label: "Move through the results" },
    ],
  },
  {
    title: "Resource list",
    shortcuts: [
      { keys: ["j", "k"], label: "Move the row cursor down, up; the arrows too" },
      { keys: ["g", "g"], label: "First row; Home too" },
      { keys: ["G"], label: "Last row; End too" },
      { keys: ["/"], label: "Filter the list" },
      { keys: ["Enter"], label: "Open the detail of the row beside the list" },
      { keys: ["Space"], label: "Open the detail of the row too" },
      { keys: ["x"], label: "Select or unselect the workload, to restart several at once" },
      { keys: ["Shift", "F10"], label: "Menu of the actions of the row; the Menu key too" },
      { keys: ["Esc"], label: "In the filter: clear it. On the rows: close the detail and clear the filter" },
      { keys: ["r"], label: "After a failure, or while the cluster is down: retry" },
    ],
  },
  {
    title: "On a resource",
    shortcuts: [
      { keys: ["l"], label: "Logs, from its row too" },
      { keys: ["s"], label: "Shell, from its row too" },
      { keys: ["e"], label: "Edit YAML, review the diff, then apply; from its row too" },
      { keys: ["f"], label: "In its detail: port forward" },
      { keys: ["Ctrl", "D"], label: "In its detail: delete (always asks; on production, type the resource name)" },
    ],
  },
  {
    title: "Detail",
    shortcuts: [
      { keys: ["Left", "Right"], label: "On the tabs: switch between Overview and YAML" },
      { keys: ["Ctrl", "F"], label: "In the YAML: search, then Enter for the next match" },
      { keys: ["Ctrl", "Shift", "["], label: "In the YAML: fold the block at the cursor" },
      { keys: ["Ctrl", "Shift", "]"], label: "In the YAML: unfold the block at the cursor" },
      { keys: ["Esc"], label: "In the YAML search: close it" },
    ],
  },
  {
    title: "Logs",
    shortcuts: [
      { keys: ["n", "N"], label: "Next or previous search match" },
      { keys: ["Enter"], label: "In the search: next match, with Shift the previous one" },
      { keys: ["Esc"], label: "Close the JSON line, then clear the search" },
      { keys: ["End"], label: "Follow the logs again" },
      { keys: ["w"], label: "Wrap long lines" },
      { keys: ["o"], label: "Open the JSON line of the match, or the last one in view" },
    ],
  },
  {
    title: "Terminal",
    shortcuts: [
      { keys: ["F6"], label: "Leave the terminal" },
      { keys: ["Alt", "1-9"], label: "Goes to the shell, not to a layout; every other key does too" },
    ],
  },
  {
    title: "Tabs, panes and layouts",
    shortcuts: [
      { keys: ["Ctrl", "0"], label: "Go to Home" },
      { keys: ["Ctrl", "1-9"], label: "Go to a cluster tab" },
      { keys: ["Ctrl", "Alt", "Right"], label: "Split right" },
      { keys: ["Ctrl", "Alt", "Left"], label: "Split left" },
      { keys: ["Ctrl", "Alt", "Down"], label: "Split down" },
      { keys: ["Ctrl", "\\"], label: "Split right" },
      { keys: ["Ctrl", "-"], label: "Split down" },
      { keys: ["Ctrl", "Shift", "Arrows"], label: "Move between panes" },
      { keys: ["Ctrl", "Shift", "W"], label: "Close tab" },
      { keys: ["Alt", "1-9"], label: "Go to a layout" },
    ],
  },
];

export const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * The `aria-keyshortcuts` value of a key press, such as "l" or "Control+D", for the single keys and Ctrl keys a button
 * offers; undefined while typing (an input, the YAML editor, the terminal) or with another modifier.
 */
export const shortcutOf = (event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "target">) =>
  event.altKey || event.metaKey || event.shiftKey || event.key.length !== 1 || editable(event.target)
    ? undefined
    : event.ctrlKey
      ? `Control+${event.key.toUpperCase()}`
      : event.key;
