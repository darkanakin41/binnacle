import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { kindId, type SidebarKind } from "./components/organisms/Sidebar/kinds";
import { ClusterSidebar, type LiveBadge } from "./ClusterSidebar";
import { SETTINGS_VIEW, SettingsView, type SettingsAt } from "./Settings";
import { allowedNamespaces, displayName, environmentOf, readOnlyWhileDown, type AllClusterSettings, type ClusterSettings, type SavedForward } from "./clusters";
import type { Outage } from "./table";
import { useHome } from "./useHome";
import { KindList } from "./KindList";
import { applyTheme, followSystem, storedTheme, THEMES } from "./theme/theme";
import { Workspace, type SavedLayouts, type ShowRequest } from "./components/organisms/Workspace/Workspace";
import { KeyboardMap } from "./components/organisms/KeyboardMap/KeyboardMap";
import { StatusBar } from "./components/organisms/StatusBar/StatusBar";
import { ClusterTabs } from "./components/organisms/ClusterTabs/ClusterTabs";
import { ContextBar, type ClusterStatus } from "./components/organisms/ContextBar/ContextBar";
import { ClusterHeader } from "./components/molecules/ClusterHeader/ClusterHeader";
import { ClusterStrip } from "./components/molecules/ClusterStrip/ClusterStrip";
import { NamespacePicker } from "./components/molecules/NamespacePicker/NamespacePicker";
import { IdentityPicker, type Identity, type Impersonation } from "./components/molecules/IdentityPicker/IdentityPicker";
import { ANYWHERE, editable, KEYMAP, PALETTE_HINTS, REGION_HINTS } from "./keyboard/keys";
import { useFocusRegions } from "./keyboard/useFocusRegions";
import { useObjectHints } from "./keyboard/useObjectHints";
import { remember } from "./recent";
import { Palette, type Command, type Resource } from "./Palette";
import { selectedDetailActions, type DetailActions } from "./detailActions";
import { ResourceView, resourceView, viewResource } from "./ResourceView";
import { PodLogs, logsView, viewLogs, type LogTarget } from "./PodLogs";
import { PodShell, shellView, viewShell, type ShellTarget } from "./PodShell";
import { FORWARDS_VIEW, PortForwards, type SavedForwards } from "./PortForwards";
import { Overview } from "./OverviewView";
import { FleetProblems } from "./components/organisms/FleetProblems/FleetProblems";
import { useFleet } from "./useFleet";
import { HELM_VIEW, HelmView } from "./HelmView";
import { HelmReleaseView, releaseView, viewRelease } from "./HelmReleaseView";
import { HELM_REPOSITORIES_VIEW, HelmRepositoriesView } from "./HelmRepositoriesView";
import { UpdateNotice } from "./components/molecules/UpdateNotice/UpdateNotice";
import { checksOnStart, type AppSettings, type Available, type UpdateState } from "./updates";
import { CHANGELOG_VIEW, compareVersions, newerThan, RELEASES, viewWhatsNew, whatsNewView } from "./changelog";
import { ReleaseNotes } from "./components/organisms/ReleaseNotes/ReleaseNotes";
import { poll } from "./polling";
import "./App.css";

export type ClusterEntry = { context: string; server: string | null; auth?: string | null };
// A `login` error comes from the exec credential plugin; connecting again runs the plugin again.
export type ConnectError = { kind: "login" | "failed" | "conflict"; message: string };
export type Connection = { connecting?: boolean; version?: string; error?: ConnectError };

const NO_VIEWS = {};
const FLEET_VIEW = "fleet";

let saving = Promise.resolve();
// One save at a time, so an older file never lands after a newer one.
function save(command: string, args: Record<string, unknown>) {
  saving = saving.then(() => invoke<void>(command, args)).catch((reason) => console.error(reason));
}

export default function App() {
  const [error, setError] = useState<string>();
  // The cluster of the workspace, which stays open behind Home, so its shells go on.
  const [connected, setConnected] = useState<string>();
  const [atHome, setAtHome] = useState(true);
  const showCluster = (context: string) => {
    setKeys(false);
    setConnected(context);
    setAtHome(false);
    requestShow({ focusActive: true });
  };
  // A cluster's section when a detail opened the settings at it; `n` remounts the settings when it is asked again.
  const [settingsAt, setSettingsAt] = useState<{ at?: SettingsAt; n: number }>({ n: 0 });
  const [theme, setTheme] = useState(storedTheme);
  const [layouts, setLayouts] = useState<SavedLayouts>();
  // Undefined until loaded, and after a failed load, so a save never replaces a file the app could not read.
  const [clusterSettings, setClusterSettings] = useState<AllClusterSettings>();
  const [appSettings, setAppSettings] = useState<AppSettings>();
  const [update, setUpdate] = useState<UpdateState>();
  const home = useHome(showCluster, clusterSettings ?? {});
  const fleet = useFleet(clusterSettings);
  const [keys, setKeys] = useState(false);
  const [palette, setPalette] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState<string>();
  const [selectedActions, setSelectedActions] = useState<DetailActions>();
  const [show, requestShow] = useState<ShowRequest>();
  const [helmChanges, setHelmChanges] = useState(0);
  const [deleted, setDeleted] = useState<Resource>();
  const setShow = (request: ShowRequest) => {
    setKeys(false);
    setAtHome(false);
    requestShow(request);
  };
  // The kind the sidebar highlights: the last one shown in the cluster, which stays while a detail beside it is active.
  const [listed, setListed] = useState<{ cluster: string; kind: string }>();
  // The tab a detail was last asked to open at; `n` remounts the detail when it is asked again.
  const [starts, setStarts] = useState<Record<string, { tab?: string; n: number }>>({});
  const region = useFocusRegions();
  const objectHints = useObjectHints();
  // Per context, the open lists whose watch is down; one is enough to make the context read-only.
  // shortcut: only a list shown since the layout opened detects an outage; track it per context in Rust if an object view alone must turn read-only.
  const [outages, setOutages] = useState<Record<string, string[]>>({});
  const reportOutage = useCallback(
    (context: string, list: string, outage?: Outage) =>
      setOutages((all) => {
        const before = all[context] ?? [];
        if (before.includes(list) === !!outage) return all;
        return { ...all, [context]: outage ? [...before, list] : before.filter((other) => other !== list) };
      }),
    [],
  );
  // Per context and kind id, the badge of the open list; the Overview Refresh counts the snapshot's again.
  const [liveBadges, setLiveBadges] = useState<Record<string, Record<string, LiveBadge>>>({});
  const [recounts, setRecounts] = useState(0);
  const reportBadge = useCallback(
    (context: string, kind: string, badge?: LiveBadge) =>
      setLiveBadges((all) => {
        const { [kind]: before, ...others } = all[context] ?? {};
        // Rows change often, so an unchanged badge keeps the state and re-renders nothing.
        if (JSON.stringify(before) === JSON.stringify(badge)) return all;
        return { ...all, [context]: badge ? { ...others, [kind]: badge } : others };
      }),
    [],
  );
  // Per context, for this run only: the namespace picked in the context bar (null for all), who the context acts as,
  // and how many times its identity changed, which remounts its views so they ask again as the new identity.
  const [picked, setPicked] = useState<Record<string, string | null>>({});
  const [identities, setIdentities] = useState<Record<string, Identity>>({});
  const [epochs, setEpochs] = useState<Record<string, number>>({});
  const [namespaces, setNamespaces] = useState<Record<string, { names: string[]; error?: string }>>({});
  const [status, setStatus] = useState<ClusterStatus | { error: string }>();
  const [layoutSlot, setLayoutSlot] = useState<HTMLElement | null>(null);
  const [version, setVersion] = useState<string>();
  const namespaceOf = (context: string) => {
    const chosen = picked[context];
    return chosen === undefined ? clusterSettings?.[context]?.namespace : (chosen ?? undefined);
  };
  // A view of a context, remounted when the identity of the context changes.
  const asIdentity = (context: string, view: ReactNode) => <Fragment key={epochs[context] ?? 0}>{view}</Fragment>;

  useEffect(() => {
    if (!connected) return;
    let current = true;
    const ask = () =>
      invoke<ClusterStatus>("cluster_status", { context: connected }).then(
        (next) => current && setStatus(next),
        (error: ConnectError) => current && setStatus({ error: error.message }),
      );
    setStatus(undefined);
    const stop = poll(ask, 3000);
    invoke<Identity>("cluster_identity", { context: connected }).then(
      (identity) => current && setIdentities((all) => (all[connected] ? all : { ...all, [connected]: identity })),
      () => {},
    );
    return () => {
      current = false;
      stop();
    };
  }, [connected]);

  const listNamespaces = (context: string) =>
    invoke<string[]>("list_namespaces", { context }).then(
      (names) => setNamespaces((all) => ({ ...all, [context]: { names } })),
      (error: ConnectError) => setNamespaces((all) => ({ ...all, [context]: { names: all[context]?.names ?? [], error: error.message } })),
    );

  const impersonate = (context: string, impersonation: Impersonation | null) =>
    invoke<Identity>("impersonate", { context, impersonation }).then((identity) => {
      setIdentities((all) => ({ ...all, [context]: identity }));
      fleet.forget(context);
      setEpochs((all) => ({ ...all, [context]: (all[context] ?? 0) + 1 }));
    });

  useEffect(() => followSystem(theme), [theme]);

  // A tab in the workspace; an open one is shown rather than a second one opened.
  const openSettings = (at?: SettingsAt) => {
    // Without a section the last link is dropped, so a later mount opens at the top rather than at that section.
    setSettingsAt(({ n }) => (at ? { at, n: n + 1 } : { n }));
    setShow({ view: SETTINGS_VIEW, title: "Settings" });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteQuery(undefined);
        // Read before the palette takes the focus from the selected detail.
        setSelectedActions(selectedDetailActions());
        setPalette((open) => !open);
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === ",") {
        event.preventDefault();
        openSettings();
      } else if (event.key === "?" && !editable(event.target)) {
        event.preventDefault();
        setKeys((open) => !open);
      } else if (event.key === "Escape") {
        setKeys(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // `quiet` keeps a failed or empty check off the screen: the check on start runs unasked.
  const checkUpdate = (quiet: boolean) =>
    invoke<Available | null>("check_update").then(
      (available) => (available ? setUpdate({ available }) : quiet || setUpdate({ upToDate: true })),
      (reason) => (quiet ? console.error(reason) : setUpdate({ error: String(reason) })),
    );

  const installUpdate = (available: Available) => {
    setUpdate({ downloading: available, downloaded: 0, total: null });
    const progress = new Channel<{ downloaded: number; total: number | null }>();
    progress.onmessage = ({ downloaded, total }) => setUpdate({ downloading: available, downloaded, total });
    // On success the app restarts into the new version, so only a failure comes back.
    invoke<void>("install_update", { progress }).catch((reason) => setUpdate({ error: String(reason) }));
  };

  useEffect(() => {
    invoke<AppSettings | null>("load_app_settings").then(
      (saved) => {
        const settings = saved ?? {};
        setAppSettings(settings);
        if (checksOnStart(settings)) checkUpdate(true);
        getVersion().then((current) => {
          setVersion(current);
          const lastSeen = settings.lastSeenVersion;
          // A fresh install has no last version seen, and a downgrade nothing new to show.
          if (lastSeen && compareVersions(current, lastSeen) > 0) setShow({ view: whatsNewView(lastSeen), title: "What's new" });
          if (lastSeen !== current) changeAppSettings({ ...settings, lastSeenVersion: current });
        }, console.error);
      },
      (reason) => setError(`Settings unreadable: ${reason}`),
    );
    invoke<AllClusterSettings | null>("load_cluster_settings").then(
      (saved) => setClusterSettings(saved ?? {}),
      (reason) => setError(`Cluster settings unreadable: ${reason}`),
    );
    // shortcut: unreadable layouts start over and the next save replaces the file; keep a copy if users lose layouts.
    invoke<SavedLayouts | null>("load_layouts").then(
      (saved) => setLayouts(saved ?? {}),
      (reason) => {
        setError(`Saved layouts unreadable: ${reason}`);
        setLayouts({});
      },
    );
  }, []);

  const changeCluster = (context: string, next: ClusterSettings) => {
    if (!clusterSettings) return;
    const all = { ...clusterSettings, [context]: next };
    setClusterSettings(all);
    save("save_cluster_settings", { settings: all });
  };

  const changeAppSettings = (next: AppSettings) => {
    setAppSettings(next);
    save("save_app_settings", { settings: next });
  };

  const chooseTheme = (choice: typeof theme) => {
    setTheme(choice);
    applyTheme(choice);
    invoke("save_theme", { theme: choice });
  };

  // The view of the active tab, undefined once the last one closed.
  const activeView = (view?: string) => {
    if (!connected) return view === undefined && setAtHome(true);
    const resource = view && viewResource(view);
    if (view?.startsWith("kind:")) setListed({ cluster: connected, kind: view.slice(5) });
    else if (resource) setListed((before) => (before?.cluster === connected ? before : { cluster: connected, kind: kindId(resource) }));
    else if (!view) setListed(undefined);
  };

  const contexts = home.connected;
  const commands: Command[] = [
    ...home.clusters.flatMap(({ context }) =>
      contexts.includes(context) ? [] : [{ id: `connect:${context}`, label: `Connect to ${displayName(context, clusterSettings?.[context])}`, run: () => home.open(context) }],
    ),
    { id: "settings", label: "Open settings", keys: ["Ctrl", ","], run: () => openSettings() },
    { id: "keys", label: "Show all keys", keys: ["?"], run: () => setKeys(true) },
    { id: "forwards", label: "Show port forwards", run: () => openForwards() },
    ...(contexts.length > 1 ? [{ id: "fleet", label: "Show problems of all clusters", run: () => openFleet() }] : []),
    { id: "updates", label: "Check for updates", run: () => checkUpdate(false) },
    { id: "changelog", label: "Show full changelog", run: () => openChangelog() },
    ...THEMES.map(({ id, label }) => ({ id: `theme:${id}`, label: `Choose theme: ${label}`, run: () => chooseTheme(id) })),
  ];

  const openKind = (kind: SidebarKind) => setShow({ view: `kind:${kind.id}`, title: kind.label });

  // `beside` opens it next to the list it was selected in.
  const openResource = (resource: Resource, beside = false, tab?: string) => {
    remember(resource);
    const view = resourceView(resource);
    // Without a tab, an open detail keeps its tab, and one opened later starts at its Overview.
    setStarts((all) => (tab ? { ...all, [view]: { tab, n: (all[view]?.n ?? 0) + 1 } } : all[view] ? { ...all, [view]: { n: all[view].n } } : all));
    setShow({ view, title: `${resource.kind} ${resource.name}`, beside });
  };

  // A tab next to the detail it opens from, which stays open.
  const openLogs = (target: LogTarget) => setShow({ view: logsView(target), title: `Logs: ${target.label}` });
  const openShell = (target: ShellTarget) => setShow({ view: shellView(target), title: `Shell: ${target.pod}` });
  const openForwards = () => setShow({ view: FORWARDS_VIEW, title: "Port forwards" });
  const openFleet = () => {
    contexts.forEach(fleet.read);
    setShow({ view: FLEET_VIEW, title: "All clusters" });
  };
  const openChangelog = () => setShow({ view: CHANGELOG_VIEW, title: "Changelog" });
  // One save for every changed context, as stopping them all can change several.
  const saveForwards = (changes: SavedForwards) => {
    if (!clusterSettings) return;
    const all = { ...clusterSettings };
    for (const [context, forwards] of Object.entries(changes)) all[context] = { ...all[context], forwards };
    setClusterSettings(all);
    save("save_cluster_settings", { settings: all });
  };
  const forwarded = (context: string, forward: SavedForward, restore: boolean) => {
    if (restore) saveForwards({ [context]: [...(clusterSettings?.[context]?.forwards ?? []), forward] });
    openForwards();
  };
  // Picks the pod or the Service to forward, whose header starts it.
  const newForward = () => {
    setPaletteQuery(":service ");
    setSelectedActions(undefined);
    setPalette(true);
  };

  const overview =
    connected &&
    asIdentity(
      connected,
      <Overview
        key={connected}
        context={connected}
        settings={clusterSettings?.[connected]}
        onOpen={(resource, tab) => openResource(resource, true, tab)}
        onAllClusters={contexts.length > 1 ? openFleet : undefined}
        onRefresh={() => {
          contexts.forEach(home.probe);
          setRecounts((recounts) => recounts + 1);
        }}
        strip={
          contexts.length > 1 && (
            <ClusterStrip
              clusters={home.clusters.filter(({ context }) => contexts.includes(context))}
              settings={clusterSettings}
              reach={home.reach}
              current={connected}
              onSelect={showCluster}
            />
          )
        }
      />,
    );

  const goHome = () => {
    setKeys(false);
    setAtHome(true);
    void home.refresh();
  };

  return (
    <div className={`app env-frame ${connected && !atHome ? environmentOf(connected, clusterSettings?.[connected]) : "none"}`}>
      <ClusterTabs
        contexts={contexts}
        settings={clusterSettings}
        current={atHome ? undefined : connected}
        onSelect={showCluster}
        home={atHome}
        onHome={goHome}
      />
      <ContextBar
        {...(connected &&
          !atHome && {
            namespace: (
              <NamespacePicker
                namespace={namespaceOf(connected)}
                namespaces={allowedNamespaces(namespaces[connected]?.names ?? [], clusterSettings?.[connected]?.safety?.namespaces)}
                all={!clusterSettings?.[connected]?.safety?.namespaces?.allow?.length}
                error={namespaces[connected]?.error}
                onOpen={() => listNamespaces(connected)}
                onChange={(namespace) => setPicked((all) => ({ ...all, [connected]: namespace ?? null }))}
              />
            ),
            identity: <IdentityPicker identity={identities[connected]} onImpersonate={(impersonation) => impersonate(connected, impersonation)} />,
            status,
          })}
        layout={!atHome && <span ref={setLayoutSlot} className="ctx-layout" />}
        onSettings={() => openSettings()}
      />
      <div className="app-body">
        {connected && !atHome && (
          <div className="cluster-side">
            <ClusterHeader
              name={displayName(connected, clusterSettings?.[connected])}
              distribution={home.clusters.find(({ context }) => context === connected)?.snapshot?.distribution}
              version={home.clusters.find(({ context }) => context === connected)?.snapshot?.version}
            />
            <ClusterSidebar
              key={`${connected} ${epochs[connected] ?? 0}`}
              context={connected}
              settings={clusterSettings?.[connected]}
              namespace={namespaceOf(connected)}
              live={liveBadges[connected]}
              recount={recounts}
              current={listed?.cluster === connected ? listed.kind : undefined}
              onOpen={openKind}
            />
          </div>
        )}
        <main>
          {/* Hides the rest, which stays mounted: unmounting the workspace would lose an open edit and close the shells. */}
          {keys && <KeyboardMap groups={KEYMAP} onClose={() => setKeys(false)} />}
          {error && <p role="alert">{error}</p>}
          {atHome && (
            <div className="at-home" data-region="list" hidden={keys}>
              {home.home}
            </div>
          )}
          {layouts && (connected || !atHome) && (
            <div className="cluster-work" hidden={atHome || keys}>
              <Workspace
                // The layouts belong to the last cluster connected; "" before any.
                cluster={connected ?? ""}
                saved={layouts}
                onSave={(saved) => {
                  // Kept here too, so the workspace comes back as it was after Home when no cluster is open.
                  setLayouts(saved);
                  save("save_layouts", { layouts: saved });
                }}
                views={connected ? { "kind:/Overview": { title: "Overview", content: overview } } : NO_VIEWS}
                // Home was a tab once, which a saved layout may still hold.
                opens={(view) => view !== "clusters"}
                onActive={activeView}
                show={show}
                pickerIn={layoutSlot}
                // A kind's list, `kind:<API group>/<Kind>`, needs the cluster the layout belongs to; an object names its own.
                render={(view, title) => {
                  if (view === SETTINGS_VIEW)
                    return (
                      <SettingsView
                        key={settingsAt.n}
                        at={settingsAt.at}
                        theme={theme}
                        onTheme={chooseTheme}
                        clusters={home.clusters}
                        settings={clusterSettings ?? {}}
                        onChange={changeCluster}
                        connections={home.connections}
                        onConnect={home.open}
                        layouts={layouts ?? {}}
                        onSavedForwards={saveForwards}
                        appSettings={appSettings}
                        onAppSettings={changeAppSettings}
                      />
                    );
                  const resource = viewResource(view);
                  if (resource)
                    return asIdentity(
                      resource.context,
                      <ResourceView
                        key={starts[view]?.n}
                        start={starts[view]?.tab}
                        resource={resource}
                        settings={readOnlyWhileDown(clusterSettings?.[resource.context], !!outages[resource.context]?.length)}
                        onOpen={openResource}
                        onLogs={openLogs}
                        onShell={openShell}
                        onForwarded={forwarded}
                        onDeleted={() => setDeleted(resource)}
                        onSettings={(section) => openSettings({ context: resource.context, section })}
                      />,
                    );
                  if (view === FORWARDS_VIEW) return <PortForwards title="Port forwards" settings={clusterSettings ?? {}} onSaved={saveForwards} onNew={newForward} />;
                  if (view === FLEET_VIEW)
                    return (
                      <FleetProblems
                        contexts={contexts}
                        settings={clusterSettings}
                        reads={fleet.reads}
                        onRead={fleet.read}
                        onOpen={(context, resource, tab) => {
                          // Beside the list on its own cluster; on another one, in the workspace of that cluster.
                          if (context !== connected) showCluster(context);
                          openResource({ context, ...resource }, context === connected, tab);
                        }}
                      />
                    );
                  if (view === CHANGELOG_VIEW) return <ReleaseNotes title="Changelog" releases={RELEASES} />;
                  const lastSeen = viewWhatsNew(view);
                  if (lastSeen !== undefined)
                    return version && <ReleaseNotes title="What's new" releases={newerThan(RELEASES, lastSeen, version)} onFullChangelog={openChangelog} />;
                  const logs = viewLogs(view);
                  if (logs) return asIdentity(logs.context, <PodLogs {...logs} settings={clusterSettings?.[logs.context]?.logs} />);
                  const release = viewRelease(view);
                  if (release)
                    return asIdentity(
                      release.context,
                      <HelmReleaseView {...release} settings={readOnlyWhileDown(clusterSettings?.[release.context], !!outages[release.context]?.length)} onChanged={() => setHelmChanges((count) => count + 1)} />,
                    );
                  const shell = viewShell(view);
                  if (shell) return asIdentity(shell.context, <PodShell {...shell} />);
                  if (!connected) return null;
                  if (view === HELM_VIEW)
                    return asIdentity(
                      connected,
                      <HelmView
                        key={connected}
                        context={connected}
                        cluster={displayName(connected, clusterSettings?.[connected])}
                        namespace={namespaceOf(connected)}
                        changes={helmChanges}
                        onOpen={(release) => setShow({ view: releaseView({ context: connected, ...release }), title: `Release ${release.name}`, beside: true })}
                        onClose={() => setShow({ closeBeside: true })}
                      />,
                    );
                  if (view === HELM_REPOSITORIES_VIEW)
                    return asIdentity(connected, <HelmRepositoriesView key={connected} context={connected} settings={clusterSettings?.[connected]} />);
                  return (
                    view.startsWith("kind:") &&
                    asIdentity(
                      connected,
                      <KindList
                        key={`${connected} ${view}`}
                        context={connected}
                        cluster={displayName(connected, clusterSettings?.[connected])}
                        kind={view.slice(5)}
                        label={title}
                        namespace={namespaceOf(connected)}
                        onOpen={(resource) => openResource(resource, true)}
                        onClose={() => setShow({ closeBeside: true })}
                        onOutage={reportOutage}
                        onBadge={reportBadge}
                        metricsApi={home.clusters.find((cluster) => cluster.context === connected)?.snapshot?.metricsApi}
                        onSettings={(section) => openSettings({ context: connected, section })}
                        onSwitchCluster={goHome}
                        deleted={deleted}
                        readOnly={readOnlyWhileDown(clusterSettings?.[connected], !!outages[connected]?.length)?.safety?.readOnly}
                        settings={clusterSettings?.[connected]}
                        onSearch={(query) => {
                          setPaletteQuery(query);
                          setSelectedActions(undefined);
                          setPalette(true);
                        }}
                      />,
                    )
                  );
                }}
              />
            </div>
          )}
        </main>
      </div>
      <Palette
        open={palette}
        query={paletteQuery}
        onClose={() => setPalette(false)}
        contexts={contexts}
        current={connected}
        settings={clusterSettings}
        commands={commands}
        actions={selectedActions}
        onOpen={openResource}
        onOpenKind={(context, kind) => {
          if (context !== connected) showCluster(context);
          openKind(kind);
        }}
      />
      <StatusBar
        version={version}
        onChangelog={openChangelog}
        onCheckUpdates={() => checkUpdate(false)}
        notice={
          update && (
            <UpdateNotice state={update} onInstall={() => "available" in update && installUpdate(update.available)} onDismiss={() => setUpdate(undefined)} />
          )
        }
        hints={
          palette
            ? PALETTE_HINTS
            : keys
              ? [{ keys: ["?"], label: "Close" }]
              : // The terminal takes the keys that work anywhere else.
                [...objectHints, ...((region && REGION_HINTS[region]) ?? []), ...(region === "terminal" ? [] : ANYWHERE)]
        }
      />
    </div>
  );
}
