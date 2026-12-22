import { useEffect, useId, useState, type ReactNode } from "react";
import { addProblems } from "../../../theme/status";
import { Input } from "../../atoms/Input/Input";
import { Kbd } from "../../atoms/Kbd/Kbd";
import { editable } from "../../../keyboard/keys";
import { SidebarEntry, SidebarGroup, type Badge, type Problems, type SidebarItem } from "../SidebarGroup/SidebarGroup";
import { findKinds, groupKinds, GROUPS, kindId, OVERVIEW, shortName, type KindGroup, type ServedKind, type SidebarKind } from "./kinds";
import "./Sidebar.css";

type Props = {
  kinds: ServedKind[];
  /** Ids of the pinned kinds, in order. */
  pinned: string[];
  /** Ids of the expanded groups: "pinned", a built-in group id, "custom", or "crd:<API group>". */
  open: string[];
  onToggleGroup: (id: string) => void;
  /** Shows only the group icons. */
  rail: boolean;
  onToggleRail: () => void;
  currentId?: string;
  onSelect: (id: string) => void;
  counts?: Record<string, number>;
  problems?: Record<string, Badge>;
};

const icon = (path: ReactNode) => (
  <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
    {path}
  </svg>
);

const ICONS: Record<string, ReactNode> = {
  pinned: icon(<path d="M6 2.5h4l-.6 4 2.6 2.5H4l2.6-2.5zM8 9v4.5" />),
  cluster: icon(<path d="M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z" />),
  workloads: icon(<path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5zM2.5 5 8 8.2 13.5 5M8 8.2v6" />),
  config: icon(
    <>
      <path d="M3 4.5h10M3 11.5h10" />
      <circle cx="6" cy="4.5" r="1.8" fill="var(--bg0)" />
      <circle cx="10.5" cy="11.5" r="1.8" fill="var(--bg0)" />
    </>,
  ),
  network: icon(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M2.4 8h11.2M8 2.2c-2.2 3.4-2.2 8.2 0 11.6M8 2.2c2.2 3.4 2.2 8.2 0 11.6" />
    </>,
  ),
  storage: icon(
    <>
      <ellipse cx="8" cy="4" rx="5.2" ry="1.9" />
      <path d="M2.8 4v8c0 1 2.3 1.9 5.2 1.9s5.2-.9 5.2-1.9V4M2.8 8c0 1 2.3 1.9 5.2 1.9s5.2-.9 5.2-1.9" />
    </>,
  ),
  access: icon(<path d="M8 1.8 13 3.6v4.1c0 3.1-2.2 5.4-5 6.5-2.8-1.1-5-3.4-5-6.5V3.6z" />),
  helm: icon(
    <>
      <circle cx="8" cy="8" r="3.4" />
      <path d="M8 1.8v3M8 11.2v3M1.8 8h3M11.2 8h3M3.6 3.6l2 2M10.4 10.4l2 2M12.4 3.6l-2 2M5.6 10.4l-2 2" />
    </>,
  ),
  argo: icon(
    <>
      <circle cx="4.5" cy="4" r="1.7" />
      <circle cx="4.5" cy="12" r="1.7" />
      <circle cx="11.5" cy="6.5" r="1.7" />
      <path d="M4.5 5.7v4.6M11.5 8.2c0 2-2.5 2.3-5.5 3" />
    </>,
  ),
  custom: icon(<path d="M3 5h2.6a1.6 1.6 0 1 1 3.2 0H11v2.4a1.6 1.6 0 1 1 0 3.2V13H3z" />),
};
/** The icon of the sidebar group a kind id belongs to. */
export const kindIcon = (id: string) => ICONS[GROUPS.find((group) => group.kinds.includes(id))?.id ?? "custom"];
const SEARCH = icon(
  <>
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.4 10.4 3.4 3.4" />
  </>,
);
const RAIL = icon(
  <>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M6 3v10" />
  </>,
);

/** The problems of a group: their total, in the colour of the worst. */
const sumProblems = (kinds: SidebarKind[], problems: Record<string, Problems>) => addProblems(kinds.flatMap((kind) => problems[kind.id] ?? []));

export function Sidebar({ kinds, pinned, open, onToggleGroup, rail, onToggleRail, currentId, onSelect, counts = {}, problems = {} }: Props) {
  // The kind finder's text; null while it is closed.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const search = (text: string | null) => {
    setQuery(text);
    setActive(0);
  };
  const { all, ...grouped } = groupKinds(kinds);
  const byId = new Map(all.map((kind) => [kind.id, kind]));
  const pinnedKinds = pinned.flatMap((id) => byId.get(id) ?? []);
  // A pinned kind shows under Pinned only, so one entry at most is the current one.
  const unpinned = (groups: KindGroup[]) =>
    groups.map((group) => ({ ...group, kinds: group.kinds.filter((kind) => !pinned.includes(kind.id)) })).filter((group) => group.kinds.length > 0);
  const groups = unpinned(grouped.groups);
  const custom = unpinned(grouped.custom);
  const overview = kindId(OVERVIEW);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        onToggleRail();
      } else if (event.key === ":" && !editable(event.target)) {
        event.preventDefault();
        if (rail) onToggleRail();
        search("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rail, onToggleRail]);

  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [listId, active]);

  const item = (kind: SidebarKind): SidebarItem => ({
    id: kind.id,
    label: kind.label,
    locked: kind.locked,
    count: counts[kind.id],
    problems: problems[kind.id],
  });
  const group = (id: string, title: string, groupKinds: SidebarKind[], children?: ReactNode, counted = groupKinds) => (
    <SidebarGroup
      key={id}
      title={title}
      icon={ICONS[id]}
      items={groupKinds.map(item)}
      expanded={open.includes(id)}
      onToggle={() => onToggleGroup(id)}
      currentId={currentId}
      onSelect={onSelect}
      problems={sumProblems(counted, problems)}
    >
      {children}
    </SidebarGroup>
  );
  const customKinds = custom.flatMap((crds) => crds.kinds);

  if (rail) {
    const railGroups: KindGroup[] = [...(pinnedKinds.length ? [{ id: "pinned", title: "Pinned", kinds: pinnedKinds }] : []), ...groups, ...(custom.length ? [{ id: "custom", title: "Custom resources", kinds: customKinds }] : [])];
    return (
      <nav className="sidebar rail" aria-label="Resources" data-region="sidebar">
        <button type="button" className="rmini" aria-label="Expand sidebar (Ctrl B)" title="Expand sidebar (Ctrl B)" onClick={onToggleRail}>
          {RAIL}
        </button>
        <button
          type="button"
          className="rmini"
          aria-label="Go to kind"
          title="Go to kind (:)"
          onClick={() => {
            onToggleRail();
            search("");
          }}
        >
          {SEARCH}
        </button>
        <span className="rsep" />
        {railGroups.map(({ id, title, kinds: railKinds }) => {
          const bad = sumProblems(railKinds, problems);
          return (
            <button
              key={id}
              type="button"
              className={railKinds.some((kind) => kind.id === currentId) ? "rmini cur" : "rmini"}
              aria-label={bad ? `${title}, ${bad.count} problems` : title}
              title={title}
              onClick={() => {
                if (!open.includes(id)) onToggleGroup(id);
                onToggleRail();
              }}
            >
              {ICONS[id]}
              {bad && <i className={`dot ${bad.status}`} />}
            </button>
          );
        })}
      </nav>
    );
  }

  const matches = query === null ? [] : findKinds(all, query);
  const chosen = Math.min(active, matches.length - 1);
  const pick = (id: string) => {
    search(null);
    onSelect(id);
  };

  return (
    <nav className="sidebar" aria-label="Resources" data-region="sidebar">
      <div className="rtop">
        {query === null ? (
          <button type="button" className="find" onClick={() => search("")}>
            {SEARCH}
            <span>Go to kind</span>
            <Kbd>:</Kbd>
          </button>
        ) : (
          <Input
            autoFocus
            role="combobox"
            aria-label="Go to kind"
            aria-expanded={matches.length > 0}
            aria-controls={listId}
            aria-activedescendant={matches.length > 0 ? `${listId}-${chosen}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder="Go to kind"
            value={query}
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => {
              const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
              if (step && matches.length > 0) {
                event.preventDefault();
                setActive((chosen + step + matches.length) % matches.length);
              }
              if (event.key === "Escape") search(null);
              if (event.key === "Enter" && matches[chosen]) pick(matches[chosen].id);
            }}
            onBlur={() => query === "" && search(null)}
          />
        )}
        <button type="button" className="rmini" aria-label="Collapse sidebar (Ctrl B)" title="Collapse sidebar (Ctrl B)" onClick={onToggleRail}>
          {RAIL}
        </button>
      </div>
      {query === null ? (
        <div className="rnav">
          {byId.has(overview) && !pinned.includes(overview) && <SidebarEntry item={item(byId.get(overview)!)} currentId={currentId} onSelect={onSelect} />}
          {pinnedKinds.length > 0 && group("pinned", "Pinned", pinnedKinds)}
          {groups.map(({ id, title, kinds }) => {
            const others = kinds.filter((kind) => kind.id !== overview);
            return others.length > 0 && group(id, title, others);
          })}
          {custom.length > 0 &&
            group(
              "custom",
              "Custom resources",
              [],
              custom.map(({ id, title, kinds: crds }) => group(id, title, crds)),
              customKinds,
            )}
        </div>
      ) : (
        <div className="rnav">
          <div id={listId} role="listbox" aria-label="Matching kinds">
            {matches.map((kind, i) => (
              <div
                key={kind.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === chosen}
                className="ritem match"
                title={kind.id}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(kind.id)}
              >
                <span className="tl">{kind.label}</span>
                <span className="n">{shortName(kind.id) ?? (kind.group || "core")}</span>
              </div>
            ))}
          </div>
          {matches.length === 0 && <p className="rnote">No kind matches</p>}
        </div>
      )}
    </nav>
  );
}
