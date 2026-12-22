import { useId, type ReactNode } from "react";
import { STATUS, type Problems } from "../../../theme/status";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import "./SidebarGroup.css";

// A count of resources in a bad state; it replaces the plain count.
export type { Problems };
/** A badge with its tooltip, which names what it counts and as of when. */
export type Badge = Problems & { title?: string };

export type SidebarItem = {
  id: string;
  label: string;
  count?: number;
  problems?: Badge;
  /** The user may not list this kind; the item still opens, to say why. */
  locked?: boolean;
};

type Props = {
  title: string;
  icon?: ReactNode;
  items: SidebarItem[];
  expanded: boolean;
  onToggle: () => void;
  currentId?: string;
  onSelect: (id: string) => void;
  problems?: Problems;
  /** Nested groups, after the items: the API groups of the custom resources. */
  children?: ReactNode;
};

function Count({ count, problems }: { count?: number; problems?: Badge }) {
  if (problems) {
    return (
      <span className={`n bad ${problems.status}`} title={problems.title}>
        <StatusIcon status={problems.status} label={STATUS[problems.status].label} small />
        {problems.count}
      </span>
    );
  }
  return count === undefined ? null : <span className="n">{count}</span>;
}

const LOCK = (
  <svg className="ico sm" viewBox="0 0 16 16" role="img" aria-label="no access">
    <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export function SidebarEntry({ item, currentId, onSelect }: { item: SidebarItem; currentId?: string; onSelect: (id: string) => void }) {
  return (
    <button type="button" className={item.locked ? "ritem locked" : "ritem"} aria-current={item.id === currentId ? "page" : undefined} onClick={() => onSelect(item.id)}>
      <span className="tl">{item.label}</span>
      {item.locked ? <span className="n">{LOCK}</span> : <Count count={item.count} problems={item.problems} />}
    </button>
  );
}

export function SidebarGroup({ title, icon, items, expanded, onToggle, currentId, onSelect, problems, children }: Props) {
  const id = useId();
  return (
    <div className="rgroup">
      <button type="button" className="rhead" aria-expanded={expanded} aria-controls={id} onClick={onToggle}>
        <svg className="ico sm chev" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6.5 4.5 3.5 3.5-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {icon}
        <span className="tl">{title}</span>
        <Count problems={problems} />
      </button>
      <div id={id} className="ritems" hidden={!expanded}>
        {items.map((item) => (
          <SidebarEntry key={item.id} item={item} currentId={currentId} onSelect={onSelect} />
        ))}
        {children}
      </div>
    </div>
  );
}
