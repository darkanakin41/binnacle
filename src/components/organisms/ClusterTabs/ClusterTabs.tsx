import { useEffect, type KeyboardEvent } from "react";
import { EnvTag } from "../../atoms/EnvTag/EnvTag";
import { displayName, environmentOf, type AllClusterSettings } from "../../../clusters";
import "./ClusterTabs.css";

type Props = { contexts: string[]; settings?: AllClusterSettings; current?: string; onSelect: (context: string) => void };

/** One tab per connected cluster; Ctrl 1-9 picks a tab from anywhere, Left and Right move between them. */
export function ClusterTabs({ contexts, settings, current, onSelect }: Props) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const digit = /^Digit([1-9])$/.exec(e.code);
      const context = digit && contexts[Number(digit[1]) - 1];
      if (!e.ctrlKey || e.altKey || e.metaKey || !context) return;
      e.preventDefault();
      onSelect(context);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const move = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step || contexts.length === 0) return;
    e.preventDefault();
    const at = (Math.max(0, contexts.indexOf(current ?? "")) + step + contexts.length) % contexts.length;
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[at]?.focus();
    onSelect(contexts[at]);
  };

  const environment = current ? environmentOf(current, settings?.[current]) : "none";
  return (
    <div className={`ctabs ${environment}`} role="tablist" aria-label="Cluster tabs" data-region="cluster-tabs" onKeyDown={move}>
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
            tabIndex={selected || (!current && context === contexts[0]) ? 0 : -1}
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
