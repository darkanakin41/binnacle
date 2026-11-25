import { useEffect, useId, useState, type ReactNode } from "react";
import type { ClusterEntry, Connection } from "../../../App";
import {
  DEFAULT_COLOUR,
  DEFAULT_OPEN,
  DEFAULT_PINNED,
  displayName,
  environmentOf,
  type ClusterIcon,
  type ClusterSettings as Settings,
  type ConnectionOverride,
  type Environment,
} from "../../../clusters";
import { ACTIONS, defaultCheck, type Check } from "../../../safety";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { Tabs } from "../../molecules/Tabs/Tabs";
import { GROUPS } from "../Sidebar/kinds";
import type { Provenance, Rule } from "../../../provenance";
import { ProvenanceRules, type TestTarget } from "./ProvenanceRules";
import { MetricsSource } from "./MetricsSource";
import { ArgoCdApi } from "./ArgoCdApi";
import { QueryPacks } from "./QueryPacks";
import { Row } from "./Row";
import { Jumps } from "./Jumps";
import type { SettingsAt } from "../../../Settings";
import type { Answer, Detection, HistorySource, Probe, Variables } from "../../../metrics";
import "./ClusterSettings.css";

const COLOURS: [string, string][] = [
  [DEFAULT_COLOUR, "Blue"],
  ["#5fc9a8", "Green"],
  ["#e6a35c", "Orange"],
  ["#c79bf2", "Purple"],
  ["#e88aa8", "Pink"],
  ["#9aa5b8", "Grey"],
];

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const icon = (path: ReactNode) => (
  <svg className="ico sm" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
    {path}
  </svg>
);

const ICONS: { value: ClusterIcon; label: ReactNode }[] = [
  { value: "cube", label: <>{icon(<path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5zM2.5 5 8 8.2 13.5 5M8 8.2v6" />)}Cube</> },
  { value: "globe", label: <>{icon(<path d="M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2zM2.2 8h11.6M8 2.2c-2.4 3.2-2.4 8.4 0 11.6M8 2.2c2.4 3.2 2.4 8.4 0 11.6" />)}Globe</> },
  { value: "disk", label: <>{icon(<path d="M2.5 4.5C2.5 3.4 5 2.5 8 2.5s5.5.9 5.5 2v7c0 1.1-2.5 2-5.5 2s-5.5-.9-5.5-2zM2.5 4.5c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" />)}Disk</> },
  { value: "shield", label: <>{icon(<path d="M8 1.8 13 3.8v4c0 3-2.2 5.3-5 6.4-2.8-1.1-5-3.4-5-6.4v-4z" />)}Shield</> },
];

const ENVIRONMENTS: { value: Environment | "auto"; label: string }[] = [
  { value: "auto", label: "By context name" },
  { value: "production", label: "Production" },
  { value: "staging", label: "Staging" },
  { value: "integration", label: "Integration" },
  { value: "development", label: "Development" },
  { value: "none", label: "None" },
];

const CHECKS: { value: Check; label: string }[] = [
  { value: "confirm", label: "Confirm" },
  { value: "type", label: "Type the name" },
];

type Tab = "cluster" | "metrics";

const TABS: { value: Tab; label: string }[] = [
  { value: "cluster", label: "Cluster" },
  { value: "metrics", label: "Metrics" },
];

const tabOf = (at?: Pick<SettingsAt, "section">): Tab => (at?.section === "metrics" || at?.section === "packs" ? "metrics" : "cluster");

const JUMPS = [
  ["identity", "Identity"],
  ["connection", "Connection"],
  ["safety", "Safety"],
  ["defaults", "Defaults"],
  ["integrations", "Integrations"],
  ["forwards", "Port forwards"],
  ["advanced", "Advanced"],
] as const;

const SIDEBAR_GROUPS = [{ id: "pinned", title: "Pinned" }, ...GROUPS.filter((group) => group.kinds.length > 0)];

// Empty fields fall back to the kubeconfig or the default, so they are left out of the saved settings.
const text = (value: string) => (value.trim() === "" ? undefined : value);
const whole = (value: string) => Number.parseInt(value, 10) || undefined;
const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((other) => other !== id) : [...list, id]);

type Props = {
  /** The section a link opened the page at, whose tab shows first. */
  at?: Pick<SettingsAt, "section">;
  cluster: ClusterEntry;
  /** The kubeconfig the app reads, as the user would name it. */
  kubeconfig: string;
  settings: Settings;
  onChange: (settings: Settings) => void;
  overrides: ConnectionOverride;
  onOverridesChange: (overrides: ConnectionOverride) => void;
  connection?: Connection;
  onConnect: () => void;
  /** The groups other clusters use, offered when typing one. */
  groups: string[];
  /** The names of the saved workspace layouts of this cluster. */
  layouts: string[];
  /** The built-in provenance rules, shown read-only. */
  builtInRules: Rule[];
  /** The global provenance rules of Settings > General, which run after the cluster's own. */
  globalRules: Rule[];
  /** Evaluates the saved provenance rules against one object of the cluster. */
  onTestProvenance: (target: TestTarget) => Promise<Provenance>;
  onDetectMetrics: () => Promise<Detection>;
  onTestMetrics: (source: HistorySource, query: string, variables?: Variables) => Promise<Answer>;
  onProbeMetrics: (source: HistorySource) => Promise<Probe[]>;
  onSaveMetricsSecret: (secret: string) => Promise<void>;
  onSaveArgoCdToken: (token: string) => Promise<void>;
  /** Whether the OS keychain holds an Argo CD token for the cluster. */
  onArgoCdTokenSaved: () => Promise<boolean>;
  /** The Argo CD account of the saved token, at the saved URL. */
  onTestArgoCd: () => Promise<string>;
  /** The port forwards of the cluster. */
  forwards?: ReactNode;
};

/** Settings > Clusters for one context. Every change is reported at once; the app saves as the user goes. */
export function ClusterSettings(props: Props) {
  const { at, cluster, kubeconfig, settings, onChange, overrides, onOverridesChange, connection, onConnect, groups, layouts, builtInRules, globalRules, onTestProvenance, onDetectMetrics, onTestMetrics, onProbeMetrics, onSaveMetricsSecret, onSaveArgoCdToken, onArgoCdTokenSaved, onTestArgoCd, forwards } = props;
  const id = useId();
  const [tab, setTab] = useState(() => tabOf(at));
  // Each new link selects its tab during the render, so the section is on the page when Settings scrolls to it.
  const [linked, setLinked] = useState(at);
  if (at !== linked) {
    setLinked(at);
    if (at) setTab(tabOf(at));
  }
  const set = (change: Partial<Settings>) => onChange({ ...settings, ...change });
  const setMetrics = (change: Partial<NonNullable<Settings["metrics"]>>) => {
    const metrics = { ...settings.metrics, ...change };
    set({ metrics: Object.values(metrics).some((value) => value !== undefined) ? metrics : undefined });
  };
  const history = settings.metrics?.history;
  const setOverride = (change: Partial<ConnectionOverride>) => onOverridesChange({ ...overrides, ...change });
  const logs = settings.logs ?? {};
  const advanced = settings.advanced ?? {};
  const pinned = settings.pinned ?? DEFAULT_PINNED;
  const open = settings.open ?? DEFAULT_OPEN;
  const safety = settings.safety ?? {};
  const production = environmentOf(cluster.context, settings) === "production";
  const [tokenSaved, setTokenSaved] = useState<boolean | string>();
  // Asked once per cluster: the app passes a new function on every render.
  useEffect(() => {
    onArgoCdTokenSaved().then(setTokenSaved, (reason: { message?: string }) => setTokenSaved(reason.message ?? String(reason)));
  }, [cluster.context]);
  const ownRules = settings.provenance?.rules?.length ?? 0;

  return (
    <div className="cpage">
      <header className="chead">
        <span className="cdot lg" style={{ background: settings.colour ?? DEFAULT_COLOUR }} />
        <div>
          <h2>{displayName(cluster.context, settings)}</h2>
          <div className="faint mono">
            {kubeconfig} &middot; {cluster.context}
          </div>
        </div>
        <span className="faint saves">Changes save as you go</span>
      </header>

      <Tabs label="Settings of the cluster" tabs={TABS} value={tab} onChange={setTab}>
        {tab === "cluster" ? (
          <div className="cbody">
            <Jumps sections={JUMPS.filter(([key]) => key !== "forwards" || forwards).map(([key, label]) => ({ id: `${id}-${key}`, label }))} />
            <div className="csecs">
              <section className="csec" aria-labelledby={`${id}-identity`}>
                <h3 id={`${id}-identity`}>Identity</h3>
                <div className="fcard">
                  <Row label="Display name" htmlFor={`${id}-name`}>
                    <Input id={`${id}-name`} className="wide" value={settings.name ?? ""} placeholder={cluster.context} onChange={(e) => set({ name: text(e.target.value) })} />
                  </Row>
                  <Row label="Colour and icon" hint="Shown on the cluster tab and in the palette">
                    <div className="swatches" role="radiogroup" aria-label="Colour">
                      {COLOURS.map(([colour, name]) => (
                        <label key={colour} className="cdot sw" style={{ background: colour }}>
                          <input type="radio" className="sr" name={`${id}-colour`} aria-label={name} checked={(settings.colour ?? DEFAULT_COLOUR) === colour} onChange={() => set({ colour })} />
                        </label>
                      ))}
                    </div>
                    <Segmented label="Icon" options={ICONS} value={settings.icon ?? "cube"} onChange={(icon) => set({ icon })} />
                  </Row>
                  <Row label="Environment">
                    <Segmented
                      label="Environment"
                      options={ENVIRONMENTS}
                      value={settings.environment ?? "auto"}
                      onChange={(environment) => set({ environment: environment === "auto" ? undefined : environment })}
                    />
                    <span className="hint">
                      By context name: <span className="mono">*prod*</span> Production, <span className="mono">*stag*</span> Staging,{" "}
                      <span className="mono">*int*</span> Integration, <span className="mono">*dev*</span> Development. None shows no tag.
                    </span>
                  </Row>
                  <Row label="Group" hint="Folder in the cluster list" htmlFor={`${id}-group`}>
                    <Input id={`${id}-group`} className="wide" list={`${id}-groups`} value={settings.group ?? ""} placeholder="No group" onChange={(e) => set({ group: text(e.target.value) })} />
                    <datalist id={`${id}-groups`}>
                      {groups.map((group) => (
                        <option key={group} value={group} />
                      ))}
                    </datalist>
                  </Row>
                </div>
              </section>

              <section className="csec" aria-labelledby={`${id}-connection`}>
                <h3 id={`${id}-connection`}>Connection and auth</h3>
                <div className="fcard">
                  <p className="callout">Binnacle stores these overrides in its own config. It never writes to your kubeconfig.</p>
                  <Row label="Kubeconfig" hint="Read-only">
                    <span className="mono">{kubeconfig}</span>
                  </Row>
                  <Row label="Context">
                    <span className="mono">{cluster.context}</span>
                  </Row>
                  <Row label="Server">
                    <span className="mono">{cluster.server ?? "Not set in the kubeconfig"}</span>
                  </Row>
                  <Row label="Authentication" hint="From the kubeconfig">
                    <span>{cluster.auth ?? "None"}</span>
                    {connection?.version && <span className="faint">Connected, Kubernetes {connection.version}</span>}
                    {connection?.error && <span role="alert">{connection.error.message}</span>}
                    <Button size="sm" loading={connection?.connecting} onClick={onConnect}>
                      {connection?.error?.kind === "login" ? "Log in again" : connection?.version ? "Test again" : "Test connection"}
                    </Button>
                  </Row>
                  <Row label="Proxy URL" htmlFor={`${id}-proxy`}>
                    <Input id={`${id}-proxy`} className="wide" value={overrides.proxyUrl ?? ""} placeholder="From the kubeconfig" onChange={(e) => setOverride({ proxyUrl: text(e.target.value) })} />
                  </Row>
                  <Row label="Custom CA" hint="A PEM file that replaces the kubeconfig CA" htmlFor={`${id}-ca`}>
                    <Input
                      id={`${id}-ca`}
                      className="wide"
                      value={overrides.certificateAuthority ?? ""}
                      placeholder="Use the kubeconfig CA"
                      onChange={(e) => setOverride({ certificateAuthority: text(e.target.value) })}
                    />
                  </Row>
                  <Row label="TLS server name" htmlFor={`${id}-tls`}>
                    <Input id={`${id}-tls`} className="wide" value={overrides.tlsServerName ?? ""} placeholder="From the kubeconfig" onChange={(e) => setOverride({ tlsServerName: text(e.target.value) })} />
                  </Row>
                  <Row label="Connect timeout" hint="Seconds" htmlFor={`${id}-timeout`}>
                    <Input
                      id={`${id}-timeout`}
                      className="short"
                      type="number"
                      min={1}
                      value={overrides.connectTimeoutSeconds ?? ""}
                      placeholder="30"
                      onChange={(e) => setOverride({ connectTimeoutSeconds: whole(e.target.value) })}
                    />
                  </Row>
                </div>
              </section>

              <section className="csec" aria-labelledby={`${id}-safety`}>
                <h3 id={`${id}-safety`}>Safety</h3>
                <div className="fcard">
                  <p className="callout">Every destructive action asks for confirmation. Production always asks to type the name.</p>
                  <Row label="Read-only mode" hint="Hides every write action, and the app refuses them">
                    <label>
                      <input type="checkbox" checked={safety.readOnly ?? false} onChange={(e) => set({ safety: { ...safety, readOnly: e.target.checked || undefined } })} />
                      Read-only
                    </label>
                  </Row>
                  {(["allow", "deny"] as const).map((list) => (
                    <Row
                      key={list}
                      label={list === "allow" ? "Namespaces shown" : "Namespaces hidden"}
                      hint={list === "allow" ? "In the namespace picker; * matches any text. Empty shows all" : "From the namespace picker; * matches any text"}
                      htmlFor={`${id}-namespaces-${list}`}
                    >
                      <Input
                        id={`${id}-namespaces-${list}`}
                        className="wide"
                        value={safety.namespaces?.[list]?.join(",") ?? ""}
                        placeholder={list === "allow" ? "apps, team-*" : "kube-*"}
                        onChange={(e) => set({ safety: { ...safety, namespaces: { ...safety.namespaces, [list]: text(e.target.value)?.split(",") } } })}
                      />
                    </Row>
                  ))}
                  {ACTIONS.map(({ action, label, scope }) => (
                    <Row key={action} label={label}>
                      {production ? (
                        <span>{scope === "cluster" ? "Type the cluster name" : "Type the resource name"}</span>
                      ) : (
                        <Segmented
                          label={label}
                          options={CHECKS}
                          value={safety.checks?.[action] ?? defaultCheck(action)}
                          onChange={(check) => set({ safety: { ...safety, checks: { ...safety.checks, [action]: check } } })}
                        />
                      )}
                    </Row>
                  ))}
                </div>
              </section>

              <section className="csec" aria-labelledby={`${id}-defaults`}>
                <h3 id={`${id}-defaults`}>Defaults</h3>
                <div className="fcard">
                  <Row label="Namespace" htmlFor={`${id}-namespace`}>
                    <Input id={`${id}-namespace`} className="wide" value={settings.namespace ?? ""} placeholder="All namespaces" onChange={(e) => set({ namespace: text(e.target.value) })} />
                  </Row>
                  <Row label="Pinned kinds">
                    <div className="tokens">
                      {pinned.map((kind) => (
                        <span key={kind} className="token">
                          {kind.split("/")[1]}
                        </span>
                      ))}
                    </div>
                    <details className="choices">
                      <summary>Choose pinned kinds</summary>
                      {GROUPS.filter((group) => group.kinds.length > 0).map((group) => (
                        <fieldset key={group.id}>
                          <legend>{group.title}</legend>
                          {group.kinds.map((kind) => (
                            <label key={kind}>
                              <input type="checkbox" checked={pinned.includes(kind)} onChange={() => set({ pinned: toggle(pinned, kind) })} />
                              {kind.split("/")[1]}
                            </label>
                          ))}
                        </fieldset>
                      ))}
                    </details>
                  </Row>
                  <Row label="Sidebar groups open" hint="Remembered per cluster after that">
                    <fieldset className="checks">
                      <legend className="sr">Sidebar groups open</legend>
                      {SIDEBAR_GROUPS.map((group) => (
                        <label key={group.id}>
                          <input type="checkbox" checked={open.includes(group.id)} onChange={() => set({ open: toggle(open, group.id) })} />
                          {group.title}
                        </label>
                      ))}
                    </fieldset>
                  </Row>
                  <Row label="Saved layouts" hint="Saved and switched from the workspace">
                    {layouts.length > 0 ? (
                      <div className="tokens">
                        {layouts.map((layout) => (
                          <span key={layout} className="token">
                            {layout}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="faint">None yet</span>
                    )}
                  </Row>
                  <Row label="Logs">
                    <fieldset className="checks">
                      <legend className="sr">Logs</legend>
                      <label>
                        Tail
                        <Input className="short" type="number" min={1} aria-label="Tail lines" value={logs.tail ?? ""} placeholder="500" onChange={(e) => set({ logs: { ...logs, tail: whole(e.target.value) } })} />
                        lines
                      </label>
                      <label>
                        Follow
                        <Input
                          className="short"
                          type="number"
                          min={1}
                          max={20}
                          aria-label="Pods followed at once"
                          value={logs.maxStreams ?? ""}
                          placeholder="5"
                          onChange={(e) => set({ logs: { ...logs, maxStreams: whole(e.target.value) } })}
                        />
                        pods at once
                      </label>
                      <label>
                        <input type="checkbox" checked={logs.timestamps ?? true} onChange={(e) => set({ logs: { ...logs, timestamps: e.target.checked } })} />
                        Timestamps
                      </label>
                      <label>
                        <input type="checkbox" checked={logs.previous ?? false} onChange={(e) => set({ logs: { ...logs, previous: e.target.checked } })} />
                        Previous container
                      </label>
                    </fieldset>
                  </Row>
                  <Row label="Shell" hint="Tried in order, separated by commas" htmlFor={`${id}-shells`}>
                    <Input
                      id={`${id}-shells`}
                      className="wide"
                      value={settings.shells?.join(",") ?? ""}
                      placeholder="/bin/bash, /bin/sh, busybox sh"
                      onChange={(e) => set({ shells: text(e.target.value)?.split(",") })}
                    />
                  </Row>
                </div>
              </section>

              <section className="csec" aria-labelledby={`${id}-integrations`}>
                <h3 id={`${id}-integrations`}>Integrations</h3>
                <div className="fcard">
                  <Row label="Metrics" hint="Where the Metrics tab of a resource reads its history">
                    {!history ? (
                      <span className="faint">No history source</span>
                    ) : history.via === "service" ? (
                      <span className="mono">
                        service {history.namespace}/{history.name}:{history.port}
                      </span>
                    ) : (
                      <span className="mono">{history.url}</span>
                    )}
                  </Row>
                  <Row label="Provenance rules">
                    <span>
                      {count(globalRules.length, "global rule")}, then {count(ownRules, "rule")} of this cluster
                    </span>
                  </Row>
                  <Row label="Argo CD API">
                    <span className={settings.argocd?.url ? "mono" : "faint"}>{settings.argocd?.url ?? "No API URL"}</span>
                    <span className="faint">
                      {tokenSaved === undefined
                        ? "Reading the token"
                        : typeof tokenSaved === "string"
                          ? `Token unreadable: ${tokenSaved}`
                          : tokenSaved
                            ? "Token saved in the OS keychain"
                            : "No token"}
                    </span>
                  </Row>
                  <Row label="Helm binary">
                    {settings.helm?.binary ? <span className="mono">{settings.helm.binary}</span> : <span className="faint">helm, from the PATH</span>}
                  </Row>
                </div>
              </section>

              <ArgoCdApi
                url={settings.argocd?.url}
                onChange={(url) => set({ argocd: url ? { url } : undefined })}
                onSaveToken={(token) => onSaveArgoCdToken(token).then(() => setTokenSaved(token !== ""))}
                onTest={onTestArgoCd}
              />

              <ProvenanceRules
                rules={settings.provenance?.rules ?? []}
                onChange={(rules) => set({ provenance: { ...settings.provenance, rules: rules.length > 0 ? rules : undefined } })}
                global={globalRules}
                builtIn={builtInRules}
                onTest={onTestProvenance}
                folded
              />

              <section className="csec" aria-labelledby={`${id}-helm`}>
                <h3 id={`${id}-helm`}>Helm</h3>
                <div className="fcard">
                  <Row label="Helm binary" hint="Its path; empty runs helm from the PATH" htmlFor={`${id}-helm-binary`}>
                    <Input
                      id={`${id}-helm-binary`}
                      className="wide"
                      value={settings.helm?.binary ?? ""}
                      placeholder="helm"
                      spellCheck={false}
                      onChange={(e) => set({ helm: text(e.target.value) === undefined ? undefined : { binary: e.target.value } })}
                    />
                  </Row>
                </div>
              </section>

              {forwards && (
                <section className="csec" aria-labelledby={`${id}-forwards`}>
                  <h3 id={`${id}-forwards`}>Port forwards</h3>
                  <div className="fcard">{forwards}</div>
                </section>
              )}

              <details className="csec">
                <summary>
                  <h3 id={`${id}-advanced`}>Advanced</h3>
                </summary>
                <div className="fcard">
                  <p className="callout">You rarely need this. The defaults suit clusters up to a few thousand objects per kind.</p>
                  {(
                    [
                      ["lingerSeconds", "Watch linger", "Seconds a watch stays open after you leave a view", 30],
                      ["pageSize", "First page size", "Objects listed before the watch starts", 500],
                      ["maxWatches", "Max live watches", "Older watches close first", 12],
                      ["discoveryRefreshMinutes", "Discovery cache", "Minutes before kinds and CRDs are found again", 10],
                    ] as const
                  ).map(([key, label, hint, fallback]) => (
                    <Row key={key} label={label} hint={hint} htmlFor={`${id}-${key}`}>
                      <Input
                        id={`${id}-${key}`}
                        className="short"
                        type="number"
                        min={1}
                        value={advanced[key] ?? ""}
                        placeholder={String(fallback)}
                        onChange={(e) => set({ advanced: { ...advanced, [key]: whole(e.target.value) } })}
                      />
                    </Row>
                  ))}
                </div>
              </details>
            </div>
          </div>
        ) : (
          <div className="csecs">
            <MetricsSource
              source={history}
              onChange={(history) => setMetrics({ history })}
              onDetect={onDetectMetrics}
              onTest={onTestMetrics}
              onSaveSecret={onSaveMetricsSecret}
            />

            {history && (
              <QueryPacks
                pack={settings.metrics?.pack}
                overrides={settings.metrics?.queries ?? {}}
                onChange={(pack, queries) => setMetrics({ pack, queries: Object.keys(queries).length > 0 ? queries : undefined })}
                onProbe={() => onProbeMetrics(history)}
                onTest={(query, variables) => onTestMetrics(history, query, variables)}
              />
            )}
          </div>
        )}
      </Tabs>
    </div>
  );
}
