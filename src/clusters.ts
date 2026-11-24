import type { HistorySource } from "./metrics";
import type { Rule } from "./provenance";
import type { Safety } from "./safety";

/** Absent means the context-name rules decide. */
export type Environment = "production" | "staging" | "integration" | "development" | "none";
export type ClusterIcon = "cube" | "globe" | "disk" | "shield";

/** Settings > Clusters for one context, saved in `clusters.json` of the app config, never in the kubeconfig. */
export type ClusterSettings = {
  name?: string;
  colour?: string;
  icon?: ClusterIcon;
  environment?: Environment;
  /** The folder of the cluster list. */
  group?: string;
  /** Absent means all namespaces. */
  namespace?: string;
  /** Sidebar kind ids, in order. */
  pinned?: string[];
  /** Sidebar groups open on a first visit; the sidebar remembers them per cluster after that. */
  open?: string[];
  /** `maxStreams`: the pods a log view follows at once, 5 by default and 20 at most. */
  logs?: { tail?: number; timestamps?: boolean; previous?: boolean; maxStreams?: number };
  /** Tried in order; entries keep their spaces as typed. */
  shells?: string[];
  advanced?: { lingerSeconds?: number; pageSize?: number; maxWatches?: number; discoveryRefreshMinutes?: number };
  /** The app reads `safety.readOnly` in Rust too, to refuse writes. */
  safety?: Safety;
  /** Started again on launch, in Rust. */
  forwards?: SavedForward[];
  /** Rust reads these custom rules, which run before the built-in ones. */
  provenance?: { rules?: Rule[] };
  /** Absent `history` means no PromQL source, so live values only. Absent `pack` means the one whose metric names the
   * source has; `queries` holds the user's PromQL per panel, in place of the pack's. */
  metrics?: { history?: HistorySource; pack?: string; queries?: Record<string, string> };
  /** Rust runs `binary`, a path, else `helm` on the PATH. */
  helm?: { binary?: string };
  /** Rust reads the URL of the Argo CD API, whose token stays in the OS keychain. */
  argocd?: { url?: string };
};

/** A port-forward to restore on launch: `port` of the pod or the Service, on 127.0.0.1:`localPort`. */
export type SavedForward = { namespace: string; kind: "Pod" | "Service"; name: string; port: number; localPort: number };

export const sameForward = (a: SavedForward, b: SavedForward) =>
  a.localPort === b.localPort && a.namespace === b.namespace && a.kind === b.kind && a.name === b.name && a.port === b.port;

/** Keyed by context. */
export type AllClusterSettings = Record<string, ClusterSettings>;

/** Stored in `connections.json` of the app config, never in the kubeconfig. */
export type ConnectionOverride = {
  proxyUrl?: string;
  certificateAuthority?: string;
  tlsServerName?: string;
  connectTimeoutSeconds?: number;
};

export const DEFAULT_COLOUR = "#7aa2ff";
export const DEFAULT_PINNED = ["/Pod", "apps/Deployment", "/Service"];
export const DEFAULT_OPEN = ["pinned", "workloads"];

export const displayName = (context: string, settings?: ClusterSettings) => settings?.name?.trim() || context;

// In order, so a context named like "prod-dev" counts as production.
const RULES: [string, Environment][] = [
  ["prod", "production"],
  ["stag", "staging"],
  ["int", "integration"],
  ["dev", "development"],
];

/** An unreachable cluster is read-only until it is back: its settings with read-only mode on. */
export const readOnlyWhileDown = (settings: ClusterSettings | undefined, down: boolean): ClusterSettings | undefined =>
  down ? { ...settings, safety: { ...settings?.safety, readOnly: true } } : settings;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const matches = (patterns: string[], name: string) =>
  patterns.some((pattern) => new RegExp(`^${pattern.trim().split("*").map(escape).join(".*")}$`).test(name));

/** The namespaces the namespace picker offers: in the allow list when there is one, and not in the deny list. */
export function allowedNamespaces(namespaces: string[], lists: { allow?: string[]; deny?: string[] } = {}): string[] {
  const { allow = [], deny = [] } = lists;
  return namespaces.filter((name) => (allow.length === 0 || matches(allow, name)) && !matches(deny, name));
}

/** The environment set by hand, else the first context-name rule that matches. */
export const environmentOf = (context: string, settings?: ClusterSettings): Environment =>
  settings?.environment ?? RULES.find(([part]) => context.toLowerCase().includes(part))?.[1] ?? "none";
