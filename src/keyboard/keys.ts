// The keyboard model of the "Focus order" and "Keyboard map" prototypes.

/** The focus regions, in F6 order. A region joins the cycle when an element with `data-region="<id>"` is mounted. */
export const REGIONS = ["cluster-tabs", "search", "context", "sidebar", "list-toolbar", "list", "logs", "detail-actions", "detail", "terminal"] as const;
export type Region = (typeof REGIONS)[number];

export type Shortcut = { keys: string[]; label: string };
export type ShortcutGroup = { title: string; shortcuts: Shortcut[] };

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

export const REGION_HINTS: Partial<Record<Region, Shortcut[]>> = {
  "cluster-tabs": [
    { keys: ["Left", "Right"], label: "Switch cluster" },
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
  list: [
    { keys: ["Up", "Down"], label: "Move" },
    { keys: ["Enter"], label: "Open" },
    { keys: ["Alt", "1-9"], label: "Layout" },
  ],
  logs: [
    { keys: ["n", "N"], label: "Next match" },
    { keys: ["Esc"], label: "Clear search" },
    { keys: ["End"], label: "Follow" },
    { keys: ["w"], label: "Wrap" },
  ],
  detail: [
    { keys: ["Left", "Right"], label: "On the tabs: switch view" },
    { keys: ["Ctrl", "F"], label: "In the YAML: search" },
    { keys: ["Esc"], label: "Back to the list" },
  ],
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
      { keys: ["Enter"], label: "In Go to kind: open the first match" },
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
      { keys: ["Up", "Down"], label: "Move the row cursor" },
      { keys: ["Home", "End"], label: "First or last row" },
      { keys: ["Enter"], label: "Open the detail of the row beside the list" },
      { keys: ["Esc"], label: "In the filter: clear it" },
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
      { keys: ["Esc"], label: "Clear the search" },
      { keys: ["End"], label: "Follow the logs again" },
      { keys: ["w"], label: "Wrap long lines" },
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
      { keys: ["Ctrl", "1-9"], label: "Go to a cluster tab" },
      { keys: ["Alt", "1-9"], label: "Go to a layout" },
    ],
  },
];

export const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
