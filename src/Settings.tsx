import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ClusterEntry, Connection } from "./App";
import { DEFAULT_COLOUR, displayName, type AllClusterSettings, type ClusterSettings as Settings, type ConnectionOverride } from "./clusters";
import { ClusterSettings } from "./components/organisms/ClusterSettings/ClusterSettings";
import type { SavedLayouts } from "./components/organisms/Workspace/Workspace";
import { ThemePicker } from "./components/molecules/ThemePicker/ThemePicker";
import { KeyboardMap } from "./components/organisms/KeyboardMap/KeyboardMap";
import { ProvenanceRules } from "./components/organisms/ClusterSettings/ProvenanceRules";
import { KEYMAP } from "./keyboard/keys";
import type { Theme } from "./theme/theme";
import type { Rule } from "./provenance";
import type { Detail } from "./components/organisms/ResourceDetail/ResourceDetail";
import type { Answer, Detection, Probe } from "./metrics";
import { PortForwards, type SavedForwards } from "./PortForwards";
import { checksOnStart, type AppSettings } from "./updates";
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
  /** Undefined until loaded, and after a failed load, so a save never replaces a file the app could not read. */
  appSettings?: AppSettings;
  onAppSettings: (settings: AppSettings) => void;
};

type Page = "general" | "appearance" | "keyboard" | { context: string };

let saving = Promise.resolve();

// shortcut: no Advanced page, as no global setting beyond these exists yet; add it with the first one.
/** Settings > General, Appearance, Clusters with one page per context listed by group, and Keyboard. */
export function SettingsView({ at, theme, onTheme, clusters, settings, onChange, connections, onConnect, layouts, onSavedForwards, appSettings, onAppSettings }: Props) {
  const [page, setPage] = useState<Page>(at ? { context: at.context } : "appearance");
  const [kubeconfig, setKubeconfig] = useState("");
  const [overrides, setOverrides] = useState<Record<string, ConnectionOverride>>({});
  const [error, setError] = useState<string>();
  const [builtInRules, setBuiltInRules] = useState<Rule[]>([]);
  // Undefined until loaded, and after a failed load, so a save never replaces a file the app could not read.
  const [globalRules, setGlobalRules] = useState<Rule[]>();

  useEffect(() => {
    invoke<Rule[]>("built_in_provenance_rules").then(setBuiltInRules);
    invoke<Rule[] | null>("load_provenance_rules").then(
      (rules) => setGlobalRules(rules ?? []),
      (reason) => setError(`Global provenance rules unreadable: ${reason}`),
    );
  }, []);

  // Found by its heading's id wherever the section sits on the page.
  useEffect(() => {
    const section = at && document.querySelector<HTMLElement>(`.spage section[aria-labelledby$="-${at.section}"]`);
    if (!section) return;
    const fold = section.querySelector<HTMLDetailsElement>(":scope > details");
    if (fold) fold.open = true;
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

  const changeGlobalRules = (rules: Rule[]) => {
    setGlobalRules(rules);
    saving = saving
      .then(() => invoke<void>("save_provenance_rules", { rules }))
      .then(() => setError(undefined))
      .catch((reason) => setError(`Global provenance rules not saved: ${reason}`));
  };

  const groups = [...new Set(clusters.map(({ context }) => settings[context]?.group ?? ""))].sort((a, b) => a.localeCompare(b));
  const cluster = typeof page === "object" ? clusters.find(({ context }) => context === page.context) : undefined;
  const item = (to: "general" | "appearance" | "keyboard", label: string) => (
    <button type="button" className="ritem" aria-current={page === to ? "page" : undefined} onClick={() => setPage(to)}>
      {label}
    </button>
  );

  return (
    <div className="settings">
      <nav className="snav" aria-label="Settings sections">
        {item("general", "General")}
        {item("appearance", "Appearance")}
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
                  aria-current={cluster?.context === context ? "page" : undefined}
                  onClick={() => setPage({ context })}
                >
                  <span className="cdot" style={{ background: settings[context]?.colour ?? DEFAULT_COLOUR }} />
                  <span className="tl">{displayName(context, settings[context])}</span>
                </button>
              ))}
          </div>
        ))}
        {item("keyboard", "Keyboard")}
      </nav>
      <div className="spage">
        {error && <p role="alert">{error}</p>}
        {cluster ? (
          <ClusterSettings
            key={cluster.context}
            at={at?.context === cluster.context ? at : undefined}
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
            globalRules={globalRules ?? []}
            forwards={<PortForwards context={cluster.context} settings={settings} onSaved={onSavedForwards} />}
            onTestProvenance={(target) => invoke<Detail>("resource_detail", { context: cluster.context, ...target }).then((detail) => detail.provenance)}
            onDetectMetrics={() => invoke<Detection>("detect_metrics", { context: cluster.context })}
            onTestMetrics={(source, query, variables = {}) => invoke<Answer>("test_metrics_query", { context: cluster.context, source, query, variables })}
            onProbeMetrics={(source) => invoke<Probe[]>("probe_metrics_packs", { context: cluster.context, source })}
            onSaveMetricsSecret={(secret) => invoke<void>("save_metrics_secret", { context: cluster.context, secret })}
            onSaveArgoCdToken={(token) => invoke<void>("save_argocd_token", { context: cluster.context, token })}
            onArgoCdTokenSaved={() => invoke<boolean>("argocd_token_saved", { context: cluster.context })}
            onTestArgoCd={() => invoke<string>("argocd_test", { context: cluster.context })}
          />
        ) : page === "general" ? (
          <>
            <h1>General</h1>
            {appSettings && (
              <label>
                <input type="checkbox" checked={checksOnStart(appSettings)} onChange={(e) => onAppSettings({ ...appSettings, checkUpdates: e.target.checked })} />
                Check for updates
              </label>
            )}
            <p className="lead">The global provenance rules apply to every cluster, after the rules of the cluster.</p>
            {globalRules && <ProvenanceRules rules={globalRules} onChange={changeGlobalRules} source="Global" builtIn={builtInRules} />}
          </>
        ) : page === "keyboard" ? (
          <KeyboardMap groups={KEYMAP}>
            <p className="lead">The keys cannot be changed yet.</p>
          </KeyboardMap>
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
