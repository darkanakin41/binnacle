import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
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
import { LayoutPicker, type NamedLayout } from "../../molecules/LayoutPicker/LayoutPicker";
import { ErrorBoundary } from "../../molecules/ErrorBoundary/ErrorBoundary";
import "./Workspace.css";

export type View = { title: string; content: ReactNode };
export type { NamedLayout };
export type ClusterLayouts = { active: number; layouts: NamedLayout[] };
/** Keyed by cluster. */
export type SavedLayouts = Record<string, ClusterLayouts>;

type Props = {
  cluster: string;
  /** Keyed by view id. The first one opens in a new layout. */
  views: Record<string, View>;
  saved: SavedLayouts;
  onSave: (saved: SavedLayouts) => void;
  /**
   * Shows the tab of this view, and opens one if none is open, titled `title` or after `views`. A new object asks again.
   * `beside` opens it in a pane right of the active one, in place of the view the last `beside` request opened.
   */
  show?: { view: string; title?: string; beside?: boolean };
  /** Renders the views that are not in `views`, such as the ones `show` opens, with the title they opened with. */
  render?: (view: string, title: string) => ReactNode;
  /** Where the layout picker goes, such as the context bar; above the panes when absent. */
  pickerIn?: HTMLElement | null;
};

type ViewParams = { view: string; title?: string };

const THEME: DockviewTheme = { name: "binnacle", className: "dockview-theme-binnacle", gap: 4 };
const FIRST_LAYOUT: ClusterLayouts = { active: 0, layouts: [{ name: "Default", layout: null }] };

// Requests already handled; kept outside the component, as the workspace remounts after the settings with the same one.
const shown = new WeakSet<object>();

// Panels render inside DockviewReact's tree, so they read the current views without dockview re-creating them.
const ViewsContext = createContext<Pick<Props, "views" | "render">>({ views: {} });

function ViewPanel({ params }: IDockviewPanelProps<ViewParams>) {
  const { views, render } = useContext(ViewsContext);
  return (
    <div className="ws-view">
      <ErrorBoundary>{views[params.view]?.content ?? render?.(params.view, params.title ?? params.view)}</ErrorBoundary>
    </div>
  );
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
  return (
    <span className="ws-tab">
      {api.title}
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

function SplitRight({ containerApi, activePanel, group }: IDockviewHeaderActionsProps) {
  const { views } = useContext(ViewsContext);
  if (!activePanel) return null;
  const { view, title } = activePanel.params as ViewParams;
  return (
    <button
      type="button"
      className="ws-action"
      aria-label="Split right"
      title="Split right"
      onClick={() => openView(containerApi, view, title ?? views[view]?.title ?? view, { referenceGroup: group, direction: "right" })}
    >
      <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 3v10" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </button>
  );
}

export function Workspace({ cluster, views, saved, onSave, show, render, pickerIn }: Props) {
  const [api, setApi] = useState<DockviewApi>();
  const [all, setAll] = useState(saved);
  // The dockview listener outlives renders, so it reads these instead of the props.
  const live = useRef({ all, cluster, views, onSave });
  live.current.views = views;
  live.current.onSave = onSave;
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
        return;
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
    const { active, layouts } = live.current.all[cluster] ?? FIRST_LAYOUT;
    apply(api, layouts[active].layout);
    const saving = api.onDidLayoutChange(() => {
      const { all, cluster } = live.current;
      const { active, layouts } = all[cluster] ?? FIRST_LAYOUT;
      const next = layouts.map((named, i) => (i === active ? { ...named, layout: api.toJSON() } : named));
      commit({ ...all, [cluster]: { active, layouts: next } });
    });
    return () => saving.dispose();
  }, [api, cluster]);

  useEffect(() => {
    if (!api || !show || shown.has(show)) return;
    shown.add(show);
    // A view asked for beside the active pane is not shown in it, where it would cover what the user selected it in.
    const open = api.panels.find(
      (panel) => (panel.params as ViewParams | undefined)?.view === show.view && !(show.beside && panel.group === api.activeGroup),
    );
    const title = show.title ?? live.current.views[show.view]?.title ?? show.view;
    if (open) open.api.setActive();
    else if (!show.beside) openView(api, show.view, title);
    else {
      const previous = beside.current ? api.getPanel(beside.current) : undefined;
      const group = api.activeGroup;
      beside.current = openView(api, show.view, title, previous ? { referencePanel: previous } : group && { referenceGroup: group, direction: "right" });
      previous?.api.close();
    }
  }, [api, show]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (!e.altKey || e.ctrlKey || e.metaKey || !digit) return;
      e.preventDefault();
      select(Number(digit[1]) - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const saveAs = (name: string) => {
    if (!api) return;
    select(current.layouts.length, [...current.layouts, { name, layout: api.toJSON() }]);
  };

  const picker = (
    <LayoutPicker layouts={current.layouts} active={current.active} onSelect={select} onSaveAs={saveAs} onReset={() => api && apply(api, null)} />
  );

  return (
    <div className="ws">
      {pickerIn ? createPortal(picker, pickerIn) : <div className="ws-bar">{picker}</div>}
      <ViewsContext.Provider value={{ views, render }}>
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
