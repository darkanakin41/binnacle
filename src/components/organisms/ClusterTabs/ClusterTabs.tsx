import { useEffect, type KeyboardEvent } from "react";
import { EnvTag } from "../../atoms/EnvTag/EnvTag";
import { displayName, environmentOf, type AllClusterSettings } from "../../../clusters";
import "./ClusterTabs.css";

type Props = {
  contexts: string[];
  settings?: AllClusterSettings;
  /** The cluster shown; undefined while Home shows, and while a view of no cluster does. */
  current?: string;
  onSelect: (context: string) => void;
  /** Whether Home shows. */
  home: boolean;
  onHome: () => void;
};

/** Home, then one tab per connected cluster; Ctrl 0 and Ctrl 1-9 pick them from anywhere, Left and Right move between them. */
export function ClusterTabs({ contexts, settings, current, onSelect, home, onHome }: Props) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const digit = /^Digit([0-9])$/.exec(e.code);
      if (!digit || !e.ctrlKey || e.altKey || e.metaKey) return;
      const context = contexts[Number(digit[1]) - 1];
      if (digit[1] !== "0" && !context) return;
      e.preventDefault();
      if (context) onSelect(context);
      else onHome();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const move = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    // Home is at 0, so a context is one further than in `contexts`.
    const count = contexts.length + 1;
    const at = (contexts.indexOf(current ?? "") + 1 + step + count) % count;
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[at]?.focus();
    if (at === 0) onHome();
    else onSelect(contexts[at - 1]);
  };

  const environment = current ? environmentOf(current, settings?.[current]) : "none";
  return (
    <div className={`ctabs ${environment}`} role="tablist" aria-label="Cluster tabs" data-region="cluster-tabs" onKeyDown={move}>
      <button type="button" role="tab" className="ctab" aria-selected={home} tabIndex={current ? -1 : 0} onClick={onHome}>
        Home
      </button>
      {contexts.map((context) => {
        const selected = context === current;
        const tabEnvironment = environmentOf(context, settings?.[context]);
        return (
          <button
            key={context}
            type="button"
            role="tab"
            className={`ctab ${tabEnvironment}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(context)}
          >
            <EnvTag environment={tabEnvironment} />
            {displayName(context, settings?.[context])}
          </button>
        );
      })}
    </div>
  );
}
