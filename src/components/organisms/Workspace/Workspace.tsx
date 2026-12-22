import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  DockviewReact,
  type DockviewApi,
  type DockviewTheme,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type SerializedDockview,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { Pill } from "../../atoms/Pill/Pill";
import { LayoutPicker, type NamedLayout } from "../../molecules/LayoutPicker/LayoutPicker";
import { ErrorBoundary } from "../../molecules/ErrorBoundary/ErrorBoundary";
import { editable } from "../../../keyboard/keys";
import { PaneContext } from "./pane";
import "./Workspace.css";

export type View = { title: string; content: ReactNode };
export type { NamedLayout };
export type ClusterLayouts = { active: number; layouts: NamedLayout[] };
/** Keyed by cluster. */
export type SavedLayouts = Record<string, ClusterLayouts>;

/**
 * `view` shows the tab of a view, or opens one titled `title` or after `views`, and moves the focus into it. With
 * `beside`, it opens in a pane right of the active one, in place of the view the last `beside` request opened, and the
 * focus stays. `closeBeside` closes that view. `focusActive` moves the focus into the active view when what had it is
 * gone, such as Home. A new object asks again.
 */
export type ShowRequest = { view: string; title?: string; beside?: boolean } | { closeBeside: true } | { focusActive: true };

type Props = {
  cluster: string;
  /** Keyed by view id. The first one opens in a new layout, and in place of a saved one that holds no view of `opens`. */
  views: Record<string, View>;
  saved: SavedLayouts;
  onSave: (saved: SavedLayouts) => void;
  show?: ShowRequest;
  /** Renders the views that are not in `views`, such as the ones `show` opens, with the title they opened with. */
  render?: (view: string, title: string) => ReactNode;
  /** Where the layout picker goes, such as the context bar; above the panes when absent. */
  pickerIn?: HTMLElement | null;
  /** Whether a view still opens in a tab; a saved layout loses the tabs of the others. */
  opens?: (view: string) => boolean;
  /** Tells the view of the active tab as it changes, undefined for none. */
  onActive?: (view?: string) => void;
};

type ViewParams = { view: string; title?: string };

const THEME: DockviewTheme = { name: "binnacle", className: "dockview-theme-binnacle", gap: 4 };
const FIRST_LAYOUT: ClusterLayouts = { active: 0, layouts: [{ name: "Default", layout: null }] };

// Requests already handled; kept outside the component, as the workspace remounts after Home with the same one when no cluster is open.
const shown = new WeakSet<object>();
// The same for the focus, as a layout that opens again mounts its panels again.
const focused = new WeakSet<object>();

// Panels render inside DockviewReact's tree, so they read the current views without dockview re-creating them.
// `deleted` holds the panels whose object is gone, which their tabs show and no layout saves; `focus` names the panel to
// focus, and a new object asks again.
type Views = Pick<Props, "views" | "render"> & { focus?: { panel?: string }; deleted: ReadonlySet<string>; setDeleted: (panel: string, deleted: boolean) => void };
const ViewsContext = createContext<Views>({ views: {}, deleted: new Set(), setDeleted: () => {} });

function ViewPanel({ api, params }: IDockviewPanelProps<ViewParams>) {
  const { views, render, focus, setDeleted } = useContext(ViewsContext);
  const root = useRef<HTMLDivElement>(null);
  const [fullWidth, setFullWidth] = useState(false);
  const [visible, setVisible] = useState(api.isVisible);
  useEffect(() => {
    setVisible(api.isVisible);
    const visibility = api.onDidVisibilityChange(({ isVisible }) => setVisible(isVisible));
    return () => visibility.dispose();
  }, [api]);
  const pane = useMemo(() => ({ setFullWidth, setDeleted: (deleted: boolean) => setDeleted(api.id, deleted), visible }), [api, setDeleted, visible]);

  useEffect(() => {
    if (!fullWidth) return;
    // Another tab of the pane gives the other panes back, and this one takes the width again when it returns.
    const fit = () => (api.isVisible ? api.maximize() : api.exitMaximized());
    fit();
    const visibility = api.onDidVisibilityChange(fit);
    return () => {
      visibility.dispose();
      api.exitMaximized();
    };
  }, [api, fullWidth]);

  // A tab mounts its view when it is first shown, and keeps it mounted after: a shell or a log stream goes on while hidden.
  const [opened, setOpened] = useState(api.isVisible);
  useEffect(() => {
    if (opened) return;
    const showing = api.onDidVisibilityChange(({ isVisible }) => isVisible && setOpened(true));
    if (api.isVisible) setOpened(true);
    return () => showing.dispose();
  }, [api, opened]);

  // After the view mounted, so one that focuses its own control, such as an editor, keeps it.
  useEffect(() => {
    if (focus?.panel !== api.id || !opened || focused.has(focus)) return;
    focused.add(focus);
    if (root.current!.contains(document.activeElement)) return;
    (root.current!.querySelector<HTMLElement>("[data-region][tabindex]") ?? root.current!).focus();
  }, [api, focus, opened]);

  return (
    <div ref={root} className="ws-view" tabIndex={-1}>
      <PaneContext value={pane}>
        <ErrorBoundary>{opened && (views[params.view]?.content ?? render?.(params.view, params.title ?? params.view))}</ErrorBoundary>
      </PaneContext>
    </div>
  );
}

/** The layout to save: a pane takes the full width only while its view asks for it. */
function layoutOf(api: DockviewApi): SerializedDockview {
  // Its type leaves out maximizedNode, which it writes for a pane in full width.
  const layout = api.toJSON();
  const { maximizedNode: _, ...grid } = layout.grid as SerializedDockview["grid"] & { maximizedNode?: unknown };
  return { ...layout, grid };
}

function openView(api: DockviewApi, view: string, title: string, position?: Parameters<DockviewApi["addPanel"]>[0]["position"]) {
  let n = 1;
  while (api.getPanel(`${view}-${n}`)) n++;
  // Dockview names each pane after its active tab, so copies get a number to keep the names apart.
  api.addPanel({ id: `${view}-${n}`, component: "view", params: { view, title }, title: n > 1 ? `${title} ${n}` : title, position });
  return `${view}-${n}`;
}

// Without a nested close button, which screen readers cannot reach inside a tab; Delete closes the focused tab.
function Tab({ api }: IDockviewPanelHeaderProps) {
  const deleted = useContext(ViewsContext).deleted.has(api.id);
  const root = useRef<HTMLSpanElement>(null);
  // dockview names the tab after its title alone, which hides the pill from assistive tech.
  useEffect(() => {
    if (!deleted) return;
    const tab = root.current?.closest('[role="tab"]');
    tab?.setAttribute("aria-label", `${api.title} Deleted`);
    return () => tab?.setAttribute("aria-label", api.title ?? "");
  }, [api, deleted]);
  return (
    <span ref={root} className="ws-tab">
      {api.title}
      {deleted && <> <Pill status="term">Deleted</Pill></>}
      <span
        className="ws-tab-close"
        aria-hidden="true"
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          api.close();
        }}
      >
        <svg className="ico sm" viewBox="0 0 16 16">
          <path d="m4.5 4.5 7 7m0-7-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </span>
    </span>
  );
}

/** Opens a copy of the active view of `group` in a new pane beside it, on the side of `direction`. */
function split(api: DockviewApi, group: DockviewApi["activeGroup"], views: Record<string, View>, direction: "left" | "right" | "below") {
  const panel = group?.activePanel;
  if (!panel) return;
  const { view, title } = panel.params as ViewParams;
  openView(api, view, title ?? views[view]?.title ?? view, { referenceGroup: group, direction });
}

const SPLITS: Record<string, "left" | "right" | "below"> = { ArrowLeft: "left", ArrowRight: "right", ArrowDown: "below" };

const ARROWS: Record<string, (from: DOMRect, to: DOMRect) => number | undefined> = {
  ArrowRight: (from, to) => (to.left >= from.right - 1 ? to.left - from.right : undefined),
  ArrowLeft: (from, to) => (to.right <= from.left + 1 ? from.left - to.right : undefined),
  ArrowDown: (from, to) => (to.top >= from.bottom - 1 ? to.top - from.bottom : undefined),
  ArrowUp: (from, to) => (to.bottom <= from.top + 1 ? from.top - to.bottom : undefined),
};

/** Activates the nearest pane in the direction of `arrow` and moves the focus into it. */
function movePane(api: DockviewApi, arrow: string) {
  const from = api.activeGroup?.element.getBoundingClientRect();
  if (!from) return;
  const distance = ARROWS[arrow];
  const next = api.groups
    .map((group) => ({ group, gap: distance(from, group.element.getBoundingClientRect()) }))
    .filter((candidate): candidate is { group: (typeof api.groups)[number]; gap: number } => candidate.gap !== undefined)
    .sort((a, b) => a.gap - b.gap)[0]?.group;
  if (!next) return;
  next.activePanel?.api.setActive();
  // The row cursor or the selected tab of the pane, else its first control.
  const content = next.element.querySelector(".dv-content-container");
  content?.querySelector<HTMLElement>('[tabindex="0"], button, input')?.focus();
}

function SplitRight({ containerApi, group }: IDockviewHeaderActionsProps) {
  const { views } = useContext(ViewsContext);
  if (!group.activePanel) return null;
  return (
    <button
      type="button"
      className="ws-action"
      aria-label="Split right"
      title="Split right (Ctrl Alt Right or Ctrl \)"
      aria-keyshortcuts="Control+Alt+ArrowRight Control+\"
      onClick={() => split(containerApi, group, views, "right")}
    >
      <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 3v10" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </button>
  );
}

export function Workspace({ cluster, views, saved, onSave, show, render, pickerIn, opens, onActive }: Props) {
  const [api, setApi] = useState<DockviewApi>();
  const [all, setAll] = useState(saved);
  // The dockview listener outlives renders, so it reads these instead of the props.
  const live = useRef({ all, cluster, views, onSave, opens, onActive });
  Object.assign(live.current, { views, onSave, opens, onActive });
  const root = useRef<HTMLDivElement>(null);
  const [deleted, setDeletedPanels] = useState<ReadonlySet<string>>(new Set());
  const setDeleted = useCallback(
    (panel: string, gone: boolean) => setDeletedPanels((panels) => new Set(gone ? [...panels, panel] : [...panels].filter((id) => id !== panel))),
    [],
  );
  const [focus, setFocus] = useState<{ panel?: string }>();
  const beside = useRef<string>(undefined);
  const current = all[cluster] ?? FIRST_LAYOUT;

  const commit = (next: SavedLayouts) => {
    live.current.all = next;
    setAll(next);
    live.current.onSave(next);
  };

  const apply = (api: DockviewApi, layout: SerializedDockview | null) => {
    if (layout) {
      try {
        api.fromJSON(layout);
        const { opens = () => true } = live.current;
        const [kept, gone] = [true, false].map((open) => api.panels.filter((panel) => opens((panel.params as ViewParams).view) === open));
        gone.forEach((panel) => panel.api.close());
        if (kept.length > 0 || gone.length === 0) return;
      } catch {
        // A layout this dockview cannot read opens the first view instead of an empty workspace.
      }
    }
    api.clear();
    const [first, view] = Object.entries(live.current.views)[0] ?? [];
    if (first && view) openView(api, first, view.title);
  };

  const select = (index: number, layouts = current.layouts) => {
    if (!api || !layouts[index]) return;
    commit({ ...live.current.all, [cluster]: { active: index, layouts } });
    apply(api, layouts[index].layout);
  };

  useEffect(() => {
    if (!api) return;
    live.current.cluster = cluster;
    const showing = api.onDidActivePanelChange(({ panel }) => live.current.onActive?.((panel?.params as ViewParams | undefined)?.view));
    const { active, layouts } = live.current.all[cluster] ?? FIRST_LAYOUT;
    apply(api, layouts[active].layout);
    const saving = api.onDidLayoutChange(() => {
      const { all, cluster } = live.current;
      const { active, layouts } = all[cluster] ?? FIRST_LAYOUT;
      const next = layouts.map((named, i) => (i === active ? { ...named, layout: layoutOf(api) } : named));
      commit({ ...all, [cluster]: { active, layouts: next } });
    });
    return () => {
      showing.dispose();
      saving.dispose();
    };
  }, [api, cluster]);

  useEffect(() => {
    if (!api || !show || shown.has(show)) return;
    shown.add(show);
    if ("closeBeside" in show) {
      if (beside.current) api.getPanel(beside.current)?.api.close();
      beside.current = undefined;
      return;
    }
    if ("focusActive" in show) {
      const lost = document.activeElement === document.body || document.activeElement?.getClientRects().length === 0;
      if (lost) setFocus({ panel: api.activePanel?.id });
      return;
    }
    // A view asked for beside the active pane is not shown in it, where it would cover what the user selected it in.
    const open = api.panels.find(
      (panel) => (panel.params as ViewParams | undefined)?.view === show.view && !(show.beside && panel.group === api.activeGroup),
    );
    const title = show.title ?? live.current.views[show.view]?.title ?? show.view;
    if (open) open.api.setActive();
    if (!show.beside) setFocus({ panel: open?.id ?? openView(api, show.view, title) });
    else if (!open) {
      const previous = beside.current ? api.getPanel(beside.current) : undefined;
      const group = api.activeGroup;
      beside.current = openView(api, show.view, title, previous ? { referencePanel: previous } : group && { referenceGroup: group, direction: "right" });
      previous?.api.close();
    }
  }, [api, show]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Behind Home.
      if (!root.current?.offsetParent) return;
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (e.altKey && !e.ctrlKey && !e.metaKey && digit) {
        e.preventDefault();
        select(Number(digit[1]) - 1);
        return;
      }
      // Alt is not checked: on some layouts \ needs AltGr.
      if (!api || !e.ctrlKey || e.metaKey) return;
      if (!e.shiftKey && (e.key === "\\" || e.key === "-")) split(api, api.activeGroup, live.current.views, e.key === "-" ? "below" : "right");
      // Ctrl Alt arrows add cursors in the YAML editor and reach the shell in the terminal.
      else if (!e.shiftKey && e.altKey && SPLITS[e.key] && !editable(e.target)) split(api, api.activeGroup, live.current.views, SPLITS[e.key]);
      else if (e.shiftKey && e.key.toLowerCase() === "w") api.activePanel?.api.close();
      // Ctrl Shift arrows select words while typing.
      else if (e.shiftKey && ARROWS[e.key] && !editable(e.target)) movePane(api, e.key);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const saveAs = (name: string) => {
    if (!api) return;
    select(current.layouts.length, [...current.layouts, { name, layout: layoutOf(api) }]);
  };

  const picker = (
    <LayoutPicker layouts={current.layouts} active={current.active} onSelect={select} onSaveAs={saveAs} onReset={() => api && apply(api, null)} />
  );

  return (
    <div ref={root} className="ws">
      {pickerIn ? createPortal(picker, pickerIn) : <div className="ws-bar">{picker}</div>}
      <ViewsContext.Provider value={{ views, render, focus, deleted, setDeleted }}>
        <DockviewReact
          className="ws-dock"
          theme={THEME}
          components={{ view: ViewPanel }}
          defaultTabComponent={Tab}
          rightHeaderActionsComponent={SplitRight}
          onReady={(e) => setApi(e.api)}
        />
      </ViewsContext.Provider>
    </div>
  );
}
