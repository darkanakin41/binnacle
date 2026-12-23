import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { denial, type Denial } from "./access";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
import { AccessDenied } from "./components/molecules/AccessDenied/AccessDenied";
import { ClusterOutage, type SignIn } from "./components/molecules/ClusterOutage/ClusterOutage";
import { agedSince } from "./components/molecules/Failure/Failure";
import { NoMetricsApi } from "./components/molecules/NoMetricsApi/NoMetricsApi";
import { PermissionSummary, type Summary } from "./components/molecules/PermissionSummary/PermissionSummary";
import type { SettingsAt } from "./Settings";
import { ResourceList } from "./components/organisms/ResourceList/ResourceList";
import { RowMenu } from "./RowMenu";
import { rowKeys, useRowKeys } from "./rowActions";
import { runDetailAction } from "./detailActions";
import { resourceView } from "./ResourceView";
import { BulkRestart } from "./BulkRestart";
import { rollsOut } from "./actions";
import type { ClusterSettings } from "./clusters";
import { Button } from "./components/atoms/Button/Button";
import { NewResource, NewResourceYaml } from "./NewResource";
import type { Named } from "./components/organisms/YamlView/YamlEdit";
import type { ServedKind } from "./components/organisms/Sidebar/kinds";
import type { LiveBadge } from "./ClusterSidebar";
import { badgeOf, closeTable, entryKey, openTable, tableWindow, type Column, type Counts, type Entry, type Filter, type Grouping, type Outage, type Row, type Sort } from "./table";

type Shown = { total: number; offset: number; count: number; all: number; hidden: number; remaining: number; columns: Column[]; rows: Entry[]; counts: Counts };

type Props = {
  context: string;
  /** The cluster as Settings > Clusters names it. */
  cluster: string;
  kind: string;
  label: string;
  /** The namespace of the context bar for a namespaced kind; undefined for all. */
  namespace?: string;
  onOpen: (resource: Resource) => void;
  /** Closes the detail `onOpen` opened. */
  onClose: () => void;
  /** Tells whether the watch of the list, which `list` tells from the others, is down, and that it no longer is when the list closes. */
  onOutage: (context: string, list: string, outage?: Outage) => void;
  /** Tells the badge of the list's rows as they change, and that there is none when the list closes. */
  onBadge: (context: string, kind: string, badge?: LiveBadge) => void;
  /** Opens the palette on this query, which searches every cluster. */
  onSearch: (query: string) => void;
  /** Whether the cluster served the metrics API when it connected; false shows why the CPU and memory columns are empty. */
  metricsApi?: boolean;
  /** Opens the settings of the cluster at a section. */
  onSettings: (section: SettingsAt["section"]) => void;
  /** Shows the clusters, to work on another one while this one is down. */
  onSwitchCluster: () => void;
  /** The object the user just deleted: the row after it takes the focus. */
  deleted?: Resource;
  /** Read-only mode, or the cluster is down: no Create, and no row to select. */
  readOnly?: boolean;
  /** How the cluster confirms an action. */
  settings?: ClusterSettings;
};

/**
 * The resource list of one kind, `<API group>/<Kind>` as the sidebar keys it, on its own table view in Rust; for a kind
 * the sidebar locks, why the user may not list it. While its watch is down, it keeps the rows and says why.
 */
export function KindList({ context, cluster, kind: id, label, namespace: picked, onOpen, onClose, onOutage, onBadge, onSearch, metricsApi, onSettings, onSwitchCluster, deleted, readOnly, settings }: Props) {
  const slash = id.lastIndexOf("/");
  const [group, kind] = [id.slice(0, slash), id.slice(slash + 1)];
  const [view, setView] = useState<number>();
  const pods = group === "" && kind === "Pod";
  // Helm keeps one Secret per release revision, which crowds the list.
  const secrets = group === "" && kind === "Secret";
  const [shown, setShown] = useState<Shown>({
    total: 0,
    offset: 0,
    count: 0,
    all: 0,
    hidden: 0,
    remaining: 0,
    columns: [],
    rows: [],
    counts: { statuses: {}, problems: 0, managers: {}, values: {} },
  });
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  // When the rows on screen stopped being current, and the namespace they are of.
  const failedAt = useRef<number>(undefined);
  const rowsOf = useRef(picked);
  const fail = (message: string) => {
    failedAt.current ??= Date.now();
    setNow(Date.now());
    setError(message);
    // The rows of the namespace before are not the last data of this one.
    if (rowsOf.current !== live.current.picked) setShown((before) => ({ ...before, total: 0, offset: 0, count: 0, all: 0, rows: [] }));
  };
  const [labelError, setLabelError] = useState<string>();
  const [range, setRange] = useState<{ offset: number; limit: number }>();
  const hidden = range?.limit === 0;
  const live = useRef({ hidden, picked });
  live.current = { hidden, picked };
  const list = useId();
  const events = id === "/Event";
  const applications = id === "argoproj.io/Application";
  // While the user reads events below the top, the rows Rust pushes wait; scrolling or showing them fetches them.
  const [held, setHeld] = useState(false);
  const holding = useRef(false);
  const [sort, setSort] = useState<Sort>({ column: events ? "Last Seen" : "Status" });
  const [filter, setFilter] = useState<Filter>(pods || secrets ? { hideCompleted: true } : {});
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [grouping, setGrouping] = useState<Grouping>();
  const [selected, setSelected] = useState<string>();
  const [focused, setFocused] = useState<{ key: string; resource?: Resource }>();
  const offered = useRowKeys(focused?.resource, readOnly);
  const [menu, setMenu] = useState<{ resource: Resource; row: HTMLElement; at: { x: number; y: number } }>();
  // undefined until the access review answers, null when the user may list the kind.
  const [locked, setLocked] = useState<{ title: string; denial: Denial; namespace?: string } | null>();
  const [summary, setSummary] = useState<Summary>();
  const [outage, setOutage] = useState<Outage>();
  const [now, setNow] = useState(Date.now);
  const [signIn, setSignIn] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const [signInCommands, setSignInCommands] = useState<SignIn>();
  const [hideMetrics, setHideMetrics] = useState(false);
  const [creating, setCreating] = useState<Named>();
  // The workloads picked to restart, by row key: the list shows a window of its rows, so they are kept whole.
  const [marked, setMarked] = useState<ReadonlyMap<string, Resource>>(new Map());
  const [restarting, setRestarting] = useState(false);
  const footer = useRef<HTMLDivElement>(null);
  const markable = !readOnly && rollsOut(group, kind);
  const metrics = (pods || (group === "" && kind === "Node")) && !hideMetrics;

  useEffect(() => {
    onOutage(context, list, outage);
    if (!outage) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [context, list, outage, onOutage]);
  useEffect(() => {
    if (!error) return;
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, [error]);
  useEffect(() => () => onOutage(context, list, undefined), [context, list, onOutage]);

  const loaded = shown.columns.length > 0;
  useEffect(() => {
    if (loaded) onBadge(context, id, { problems: badgeOf(shown.counts), namespace: picked });
  }, [context, id, loaded, shown.counts, picked, onBadge]);
  useEffect(() => () => onBadge(context, id, undefined), [context, id, onBadge]);

  const expired = outage?.error.kind === "login";
  useEffect(() => {
    if (expired) invoke<SignIn>("sign_in_commands", { context }).then(setSignInCommands, () => {});
  }, [context, expired]);

  useEffect(() => {
    let current = true;
    // The sidebar asked the same, so Rust answers from its cache of the review. A failed review opens the list, whose
    // own error then says what is wrong.
    invoke<ServedKind[]>("sidebar_kinds", { context, namespace: picked }).then(
      (kinds) => {
        const served = kinds.find((served) => served.group === group && served.kind === kind);
        if (!current) return;
        if (!served?.locked) return setLocked(null);
        const namespace = served.namespace ?? undefined;
        setLocked({
          title: `You cannot list ${label}${namespace ? ` in ${namespace}` : ""}`,
          denial: denial(context, { verb: "list", group, plural: served.plural, namespace }),
          namespace,
        });
      },
      () => current && setLocked(null),
    );
    return () => {
      current = false;
    };
  }, [context, group, kind, label, picked]);

  const lockedIn = locked?.namespace;
  useEffect(() => {
    setSummary(undefined);
    if (!lockedIn) return;
    let current = true;
    invoke<Summary>("permission_summary", { context, namespace: lockedIn }).then((read) => current && setSummary(read), () => {});
    return () => {
      current = false;
    };
  }, [context, lockedIn]);

  const listable = locked === null;
  useEffect(() => {
    if (!listable) return;
    let closed = false;
    let opened: number | undefined;
    openTable(context, group, kind, picked, (update) => {
      if (closed) return;
      if ("outage" in update) return setOutage(update.outage);
      if ("live" in update) return setOutage(undefined);
      // Of a hidden list only the badge shows. The window asked once it is shown again brings the rest.
      if (live.current.hidden && !update.columns) {
        if (update.counts) onBadge(context, id, { problems: badgeOf(update.counts), namespace: live.current.picked });
        return;
      }
      setError(undefined);
      failedAt.current = undefined;
      rowsOf.current = picked;
      // Updates leave out what did not change; while the list holds, only an asked window moves its rows.
      const { asked, ...changes } = update;
      // The answer for a hidden list has no rows; keeping the last ones keeps its height, and so its scroll position.
      const none = update.rows?.length === 0 && update.offset === 0 && update.total > 0;
      setShown((before) => ({ ...before, ...changes, ...((none || (holding.current && !asked)) && { rows: before.rows, offset: before.offset }) }));
    }).then(
      (id) => {
        if (closed) return closeTable(id);
        opened = id;
        setView(id);
      },
      (reason: ConnectError) => !closed && fail(reason.message),
    );
    return () => {
      closed = true;
      if (opened !== undefined) closeTable(opened);
    };
  }, [context, group, kind, listable, picked, tries]);

  useEffect(() => {
    if (view === undefined || !range) return;
    tableWindow(view, range.offset, range.limit, sort, filter, grouping).then(
      () => setLabelError(undefined),
      (reason) => setLabelError(String(reason)),
    );
  }, [view, range, sort, filter, grouping, held]);

  // The user no longer sees the ones of the namespace before.
  useEffect(() => setMarked(new Map()), [picked]);

  const entryOf = (key: string) => shown.rows.find((entry) => entryKey(entry) === key);
  // An event opens the object it is about.
  const resourceOf = ({ involved: about, namespace, name }: Row): Resource =>
    about
      ? { context, group: about.apiVersion.includes("/") ? about.apiVersion.split("/")[0] : "", kind: about.kind, namespace: about.namespace, name: about.name }
      : { context, group, kind, namespace, name };

  // Opens the detail of a row and says which object it shows; a group row of the pods by owner opens or closes instead.
  const select = (key: string): Resource | undefined => {
    const entry = entryOf(key);
    if (!entry) return;
    if ("group" in entry) {
      const { expanded } = grouping!;
      setGrouping({ expanded: entry.group.expanded ? expanded.filter((other) => other !== key) : [...expanded, key] });
      return;
    }
    setSelected(key);
    const resource = resourceOf(entry);
    onOpen(resource);
    return resource;
  };

  const mark = (key: string) => {
    const entry = entryOf(key);
    if (!entry || "group" in entry) return;
    setMarked((before) => {
      const next = new Map(before);
      if (!next.delete(key)) next.set(key, resourceOf(entry));
      return next;
    });
  };
  const focusRows = () => footer.current?.closest(".rlist")?.querySelector<HTMLElement>(".rlist-rows")?.focus();
  // The dialog is gone, and so is its button once no target is left.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current && !restarting) focusRows();
    asked.current = restarting;
  }, [restarting]);
  const targets = [...marked.values()];

  const focusAfter = useMemo(() => {
    if (deleted?.context !== context || deleted.group !== group || deleted.kind !== kind) return;
    const entry = shown.rows.find((entry) => !("group" in entry) && entry.namespace === deleted.namespace && entry.name === deleted.name);
    return { key: entry && entryKey(entry) };
  }, [deleted]);

  if (locked)
    return (
      <>
        <AccessDenied {...locked} />
        {locked.namespace && summary && (
          <PermissionSummary
            namespace={locked.namespace}
            summary={summary}
            // The picker of the context bar owns its menu, which its chip opens.
            onSwitchNamespace={() => document.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="Control+Shift+N"]')?.click()}
          />
        )}
      </>
    );
  if (creating)
    return <NewResourceYaml context={context} group={group} kind={kind} object={creating} onClose={() => setCreating(undefined)} onCreated={onOpen} />;
  return (
    <>
      <ResourceList
        label={label}
        kind={id}
        cluster={cluster}
        namespace={picked}
        // The palette reads `ns:` but not the other keys of the list filter, so a name: term becomes a plain word.
        onSearch={(text) => onSearch(`:${kind} ${text.replace(/\bname:/gi, "").replace(/\bnamespace:/gi, "ns:")}`)}
        {...shown}
        loading={shown.columns.length === 0 && !error}
        actions={!events && <NewResource context={context} group={group} kind={kind} namespace={picked} readOnly={readOnly} onYaml={setCreating} onCreated={onOpen} />}
        // An outage has a notice of its own.
        error={outage ? undefined : error}
        asOf={failedAt.current === undefined ? undefined : agedSince(failedAt.current, now)}
        onRetry={() => {
          setError(undefined);
          setView(undefined);
          setTries((count) => count + 1);
        }}
        notice={
          outage ? (
            <ClusterOutage
              cluster={cluster}
              outage={outage}
              now={now}
              stale={shown.columns.length > 0}
              onRetry={() => invoke("retry_cluster", { context })}
              signIn={signInCommands}
              onEditConnection={() => onSettings("connection")}
              onSwitchCluster={onSwitchCluster}
              signingIn={signIn.busy}
              signInError={signIn.error}
              onSignIn={() => {
                setSignIn({ busy: true });
                invoke<void>("relogin", { context }).then(
                  () => setSignIn({ busy: false }),
                  (reason: ConnectError) => setSignIn({ busy: false, error: reason.message }),
                );
              }}
            />
          ) : (
            metrics && metricsApi === false && <NoMetricsApi cluster={cluster} onSetUp={() => onSettings("metrics")} onHide={() => setHideMetrics(true)} />
          )
        }
        sort={sort}
        onSort={setSort}
        filter={filter}
        onFilter={setFilter}
        facet={events ? "Type" : applications ? "Sync" : undefined}
        quickFacet={events}
        hiddenColumns={hiddenColumns}
        onHiddenColumns={setHiddenColumns}
        onHold={
          events
            ? (hold) => {
                holding.current = hold;
                setHeld(hold);
              }
            : undefined
        }

        labelError={labelError}
        hideToggle={pods ? "Hide completed" : secrets ? "Hide Helm releases" : undefined}
        metrics={metrics}
        grouped={pods ? grouping !== undefined : undefined}
        onGrouped={pods ? (grouped) => setGrouping(grouped ? { expanded: [] } : undefined) : undefined}
        selectedKey={selected}
        marked={markable ? { keys: new Set(marked.keys()), onToggle: mark } : undefined}
        footer={
          markable && (
            <div ref={footer} className={marked.size > 0 ? "rlist-marked some" : "rlist-marked"}>
              <span role="status">{marked.size > 0 && `${marked.size} selected`}</span>
              {marked.size > 0 && (
                <>
                  <Button size="sm" onClick={() => setRestarting(true)}>
                    Restart {marked.size === 1 ? kind.toLowerCase() : `${marked.size} ${label.toLowerCase()}`}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      // The button leaves with the selection.
                      focusRows();
                      setMarked(new Map());
                    }}
                  >
                    Clear selection
                  </Button>
                </>
              )}
            </div>
          )
        }
        onClose={() => {
          setSelected(undefined);
          onClose();
        }}
        onSelect={select}
        focusAfter={focusAfter}
        onMenu={(key, row, at) => {
          const resource = select(key);
          if (resource) setMenu({ resource, row, at });
        }}
        onFocus={(key) => {
          const entry = entryOf(key);
          setFocused((before) => (before?.key === key ? before : { key, resource: entry && !("group" in entry) ? resourceOf(entry) : undefined }));
        }}
        shortcuts={focused && { key: focused.key, keys: [...offered, ...(markable ? ["x"] : [])].join(" ") }}
        // Its detail runs the action, with its confirmations, and never one RBAC denies.
        onShortcut={(key, shortcut) => {
          if (markable && shortcut === "x") return mark(key);
          const entry = entryOf(key);
          if (!entry || "group" in entry || !rowKeys(resourceOf(entry), readOnly).includes(shortcut)) return;
          const resource = select(key);
          if (resource) runDetailAction(resourceView(resource), shortcut);
        }}
        onRange={(offset, limit) =>
          setRange((before) => (before?.offset === offset && before.limit === limit ? before : { offset, limit }))
        }
      />
      {restarting && markable && targets.length > 0 && (
        <BulkRestart
          targets={targets}
          settings={settings}
          onClose={(restarted) => {
            setRestarting(false);
            setMarked(new Map([...marked].filter((_, at) => !restarted.includes(at))));
          }}
        />
      )}
      {menu && (
        <RowMenu
          resource={menu.resource}
          at={menu.at}
          onClose={(refocus) => {
            if (refocus) menu.row.focus();
            setMenu(undefined);
          }}
        />
      )}
    </>
  );
}
