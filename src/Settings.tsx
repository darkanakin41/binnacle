import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ClusterEntry, Connection } from "./App";
import { DEFAULT_COLOUR, displayName, type AllClusterSettings, type ClusterSettings as Settings, type ConnectionOverride } from "./clusters";
import { ClusterSettings } from "./components/organisms/ClusterSettings/ClusterSettings";
import type { SavedLayouts } from "./components/organisms/Workspace/Workspace";
import { ThemePicker } from "./components/molecules/ThemePicker/ThemePicker";
import type { Theme } from "./theme/theme";
import type { Rule } from "./provenance";
import type { Detail } from "./components/organisms/ResourceDetail/ResourceDetail";
import type { Answer, Detection, Probe } from "./metrics";
import { PortForwards, type SavedForwards } from "./PortForwards";
import "./Settings.css";

export const SETTINGS_VIEW = "settings";

/** A section of a cluster's settings to open at, such as from a detail that needs a metrics source. */
export type SettingsAt = { context: string; section: "connection" | "metrics" | "packs" | "provenance" };

type Props = {
  /** Opens the settings of a cluster at one of its sections. */
  at?: SettingsAt;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  clusters: ClusterEntry[];
  settings: AllClusterSettings;
  onChange: (context: string, settings: Settings) => void;
  connections: Record<string, Connection>;
  onConnect: (context: string) => void;
  layouts: SavedLayouts;
  onSavedForwards: (changes: SavedForwards) => void;
};

let saving = Promise.resolve();

/** Settings > Appearance, then Settings > Clusters with one page per context, its clusters listed by group. */
export function SettingsView({ at, theme, onTheme, clusters, settings, onChange, connections, onConnect, layouts, onSavedForwards }: Props) {
  const [page, setPage] = useState(at?.context);
  const [kubeconfig, setKubeconfig] = useState("");
  const [overrides, setOverrides] = useState<Record<string, ConnectionOverride>>({});
  const [error, setError] = useState<string>();
  const [builtInRules, setBuiltInRules] = useState<Rule[]>([]);

  useEffect(() => {
    invoke<Rule[]>("built_in_provenance_rules").then(setBuiltInRules);
  }, []);

  // Found by its heading's id wherever the section sits on the page.
  useEffect(() => {
    const section = at && document.querySelector<HTMLElement>(`.spage section[aria-labelledby$="-${at.section}"]`);
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    section.querySelector<HTMLElement>("input, select, textarea, button")?.focus({ preventScroll: true });
  }, [at]);

  useEffect(() => {
    invoke<{ kubeconfig: string; overrides: Record<string, ConnectionOverride> }>("connection_settings").then(
      (loaded) => {
        setKubeconfig(loaded.kubeconfig);
        setOverrides(loaded.overrides);
      },
      (reason: { message: string }) => setError(`Connection overrides unreadable: ${reason.message}`),
    );
  }, []);

  const changeOverrides = (context: string, next: ConnectionOverride) => {
    setOverrides((all) => ({ ...all, [context]: next }));
    // One save at a time, so an older override never lands after a newer one.
    saving = saving
      .then(() => invoke<void>("save_connection", { context, overrides: next }))
      .then(() => setError(undefined))
      .catch((reason: { message: string }) => setError(`Override not saved: ${reason.message}`));
  };

  const groups = [...new Set(clusters.map(({ context }) => settings[context]?.group ?? ""))].sort((a, b) => a.localeCompare(b));
  const cluster = clusters.find(({ context }) => context === page);

  return (
    <div className="settings">
      <nav className="snav" aria-label="Settings sections">
        <button type="button" className="ritem" aria-current={page === undefined ? "page" : undefined} onClick={() => setPage(undefined)}>
          Appearance
        </button>
        <div className="snav-h">Clusters</div>
        {groups.map((group) => (
          <div key={group} role="group" aria-label={group || "No group"}>
            {group && <div className="rnote">{group}</div>}
            {clusters
              .filter(({ context }) => (settings[context]?.group ?? "") === group)
              .map(({ context }) => (
                <button
                  key={context}
                  type="button"
                  className="ritem cl"
                  aria-current={page === context ? "page" : undefined}
                  onClick={() => setPage(context)}
                >
                  <span className="cdot" style={{ background: settings[context]?.colour ?? DEFAULT_COLOUR }} />
                  <span className="tl">{displayName(context, settings[context])}</span>
                </button>
              ))}
          </div>
        ))}
      </nav>
      <div className="spage">
        {error && <p role="alert">{error}</p>}
        {cluster ? (
          <ClusterSettings
            key={cluster.context}
            cluster={cluster}
            kubeconfig={kubeconfig}
            settings={settings[cluster.context] ?? {}}
            onChange={(next) => onChange(cluster.context, next)}
            overrides={overrides[cluster.context] ?? {}}
            onOverridesChange={(next) => changeOverrides(cluster.context, next)}
            connection={connections[cluster.context]}
            onConnect={() => onConnect(cluster.context)}
            groups={groups.filter(Boolean)}
            layouts={layouts[cluster.context]?.layouts.map(({ name }) => name) ?? []}
            builtInRules={builtInRules}
            forwards={<PortForwards context={cluster.context} settings={settings} onSaved={onSavedForwards} />}
            onTestProvenance={(target) => invoke<Detail>("resource_detail", { context: cluster.context, ...target }).then((detail) => detail.provenance)}
            onDetectMetrics={() => invoke<Detection>("detect_metrics", { context: cluster.context })}
            onTestMetrics={(source, query, variables = {}) => invoke<Answer>("test_metrics_query", { context: cluster.context, source, query, variables })}
            onProbeMetrics={(source) => invoke<Probe[]>("probe_metrics_packs", { context: cluster.context, source })}
            onSaveMetricsSecret={(secret) => invoke<void>("save_metrics_secret", { context: cluster.context, secret })}
            onSaveArgoCdToken={(token) => invoke<void>("save_argocd_token", { context: cluster.context, token })}
          />
        ) : (
          <>
            <h1>Appearance</h1>
            <p className="lead">Changes apply right away and are saved on this computer.</p>
            <ThemePicker value={theme} onChange={onTheme} />
          </>
        )}
      </div>
    </div>
  );
}
