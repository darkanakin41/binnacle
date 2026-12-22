import type { KeyboardEvent, ReactNode } from "react";
import "./ContextBar.css";

/** What `cluster_status` answers: the watches of the cluster open now, their rows, the ones down, and the API latency. */
export type ClusterStatus = { watches: number; objects: number; down: number; latencyMs: number | null };

type Props = {
  /** The pickers of the cluster shown; absent on Home. */
  namespace?: ReactNode;
  identity?: ReactNode;
  layout?: ReactNode;
  onSettings: () => void;
  /** Undefined until the first answer; an error when the app could not reach the cluster. */
  status?: ClusterStatus | { error: string };
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Down when the API server does not answer, reconnecting while a watch retries, live otherwise. */
export function liveState(status: ClusterStatus | { error: string }): "live" | "reconnecting" | "down" {
  if ("error" in status || status.latencyMs === null) return "down";
  return status.down > 0 ? "reconnecting" : "live";
}

const LABELS = { live: "Live", reconnecting: "Reconnecting", down: "Down" };

// Left and Right move between the chips, as in any toolbar.
function move(e: KeyboardEvent<HTMLElement>) {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  const chips = [...e.currentTarget.querySelectorAll<HTMLElement>(".chip")];
  const at = chips.indexOf(e.target as HTMLElement);
  if (!step || at < 0) return;
  e.preventDefault();
  chips[(at + step + chips.length) % chips.length].focus();
}

/** The bar under the cluster tabs: the namespace, layout and identity pickers, the live state of the cluster, then the settings. */
export function ContextBar({ namespace, identity, layout, onSettings, status }: Props) {
  const state = status && liveState(status);
  return (
    <div className="ctx" role="toolbar" aria-label="Context" data-region="context" onKeyDown={move}>
      {namespace}
      {namespace && layout && <span className="sep" />}
      {layout}
      {layout && identity && <span className="sep" />}
      {/* Last: the user name arrives after the bar shows, and its width would move a picker after it under the pointer. */}
      {identity}
      <div className="spacer" />
      {status && state && (
        <span className={`live ${state}`} role="status" title={"error" in status ? status.error : undefined}>
          <span className="dot" aria-hidden="true" />
          {LABELS[state]}
          {"watches" in status && ` · ${count(status.watches, "watch", "watches")} · ${count(status.objects, "object", "objects")}`}
          {"watches" in status && status.latencyMs !== null && (
            <>
              <span className="sep" />
              <span className="faint">API {status.latencyMs} ms</span>
            </>
          )}
          <span className="sep" />
        </span>
      )}
      <button type="button" className="chip settings-toggle" aria-keyshortcuts="Control+," title="Settings (Ctrl ,)" onClick={onSettings}>
        <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
          <circle cx="8" cy="8" r="2.2" />
          <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M12.4 3.6 11 5M5 11l-1.4 1.4" />
        </svg>
        Settings
      </button>
    </div>
  );
}
