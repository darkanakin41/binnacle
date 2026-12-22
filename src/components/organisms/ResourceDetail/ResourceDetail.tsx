import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { shortcutOf } from "../../../keyboard/keys";
import { guessedOwner, provenanceRows, type ArgoApplication, type Owner, type Provenance } from "../../../provenance";
import type { SecretAccess } from "../../../secrets";
import type { NodeCapacity } from "../../../overview";
import type { Health } from "../../../table";
import type { Edit } from "../YamlView/YamlView";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { ErrorBoundary } from "../../molecules/ErrorBoundary/ErrorBoundary";
import { Failure } from "../../molecules/Failure/Failure";
import { ManagedBy } from "../../molecules/ManagedBy/ManagedBy";
import { Tabs } from "../../molecules/Tabs/Tabs";
import { DetailHeader } from "../DetailHeader/DetailHeader";
import { age } from "../ResourceList/columns";
import type { OpenLogs } from "./Containers";
import { Children, KindSections } from "./KindSections";
import { Section } from "./Section";
import { related, summaryStatus, type KubeObject, type Ref } from "./summary";
import "./ResourceDetail.css";

// The editor loads on the first YAML view, so it stays out of the start-up bundle.
const YamlView = lazy(() => import("../YamlView/YamlView").then(({ YamlView }) => ({ default: YamlView })));

export type ObjectEvent = { type: string; reason: string; message: string; count: number; last: string };
/** A pod on a node, a job of a CronJob, an ExternalSecret of a store, a CertificateRequest or a Certificate; `status` is its Status cell. */
export type Child = { namespace: string; name: string; created: string; status: string; health: Health };
/**
 * As `resource_detail` returns it; `events` and `children` are null when the user may not list them. `children` holds
 * the pods of a Node or a workload, the jobs of a CronJob, the ExternalSecrets of a store, the requests of a Certificate or the
 * Certificates of an Issuer, `nextRun` when a CronJob runs next (RFC 3339), `upstream` the ExternalSecret of a Secret
 * and then its store, or the store of an ExternalSecret, and `certificate` the cert-manager Certificate that issues a
 * Secret. `argoApplication` is null unless Argo CD deployed the object and the user can read its Application. `routes`
 * holds the hosts and paths of each route of a Traefik IngressRoute, null for a rule they do not read. `nodeCapacity` is
 * null but for a Node whose pods the user may list. `volumeUsage`, in bytes, is null but for a PersistentVolumeClaim or a
 * PersistentVolume that a running pod mounts and whose kubelet stats the user may read.
 */
export type Detail = {
  object: KubeObject;
  health: Health;
  provenance: Provenance;
  events: ObjectEvent[] | null;
  children: Child[] | null;
  nextRun: string | null;
  argoApplication: ArgoApplication | null;
  upstream: KubeObject[];
  certificate: KubeObject | null;
  routes: ({ hosts: string[]; paths: string[] } | null)[];
  nodeCapacity: NodeCapacity | null;
  volumeUsage: { used: number; capacity: number } | null;
};

export type LogStart = { container: string; previous: boolean };
/** Shows a view of the detail from its header: the Logs tab, or the YAML tab in edit mode; absent when the detail has none. */
export type DetailViews = { logs?: () => void; editYaml?: () => void };

/** A change to review: the edited object, and the edit that applies it. */
export type Draft = { object: unknown; edit: Edit };

type Props = {
  /** The tab it opens at, the Overview when absent. */
  start?: string;
  /** Who the detail is, as `resourceView` names it, so a row menu reads the actions of this object and no namesake's. */
  view?: string;
  kind: string;
  name: string;
  /** Undefined while it loads. */
  detail?: Detail;
  error?: string;
  onRetry?: () => void;
  /** Opens the detail of an object this one links to. */
  onOpen: (ref: Ref) => void;
  /**
   * The buttons of the actions the user may run on the object, such as the logs of a workload's pods. A button with
   * `aria-keyshortcuts`, such as "l" or "Control+D", also runs with that key while the focus is in the detail.
   */
  actions?: ReactNode | ((views: DetailViews) => ReactNode);
  /** What the last action did; it shows above each view, so the buttons stay in place. */
  result?: ReactNode;
  /** Says that the object was deleted, in place of its views and actions, which would show or change what is gone. */
  deleted?: ReactNode;
  /** The panel of a Logs tab, for a pod or a workload; `start` names the container and run the Overview asked for. */
  logs?: (start?: LogStart) => ReactNode;
  /** The panel of a Metrics tab, for a node, a pod or an HPA. */
  metrics?: ReactNode;
  /** The panel of a Config tab, for a pod or a workload. */
  config?: ReactNode;
  /**
   * The relations of an object on the path a request takes: in its Overview with `onGraph`, which shows the Relations
   * tab, and as that tab without.
   */
  relations?: (onGraph?: () => void) => ReactNode;
  /** The panels of the Diff and History tabs, for an Argo CD Application when the cluster has the Argo CD API. */
  argoCd?: { diff: ReactNode; history: ReactNode };
  /** The panel of the Revisions tab of a Deployment; `review` opens a rollback as an edit of the YAML. */
  revisions?: (review: (draft: Draft) => void) => ReactNode;
  /** Lets the user edit the YAML; absent, it stays read-only. */
  edit?: Edit;
  /** Reads the values of a Secret on reveal or copy; absent, they stay masked. */
  secret?: SecretAccess;
  /** Opens the provenance rules of the cluster, when who manages the object is a guess. */
  onProvenanceRule?: () => void;
};

/**
 * The detail of any kind: the shared header, then its overview (conditions, related objects, metadata), its YAML or its
 * events. An edit of the YAML shows alone.
 */
export function ResourceDetail({ start = "overview", view: identity, kind, name, detail, error, onRetry, onOpen, actions, result, deleted, logs, metrics, config, relations, argoCd, revisions, edit, secret, onProvenanceRule }: Props) {
  const [view, setView] = useState(start);
  const [logStart, setLogStart] = useState<LogStart>();
  // The version in edit. A new version of the object leaves it alone: the API server refuses to apply it over that one.
  const [editing, setEditing] = useState<{ object: KubeObject; draft?: Draft }>();
  const object = detail?.object;
  const showView = (next: string) => {
    if (next === view) return;
    setView(next);
    setEditing(undefined);
  };
  const views: DetailViews = {
    logs: logs && (() => showView("logs")),
    editYaml:
      edit &&
      (() => {
        setView("yaml");
        setEditing(object && { object });
      }),
  };

  // The edit replaces the header, so the control that opened it is new when the edit ends.
  const root = useRef<HTMLElement>(null);
  const edited = useRef(false);
  useEffect(() => {
    if (edited.current && !editing) root.current?.querySelector<HTMLButtonElement>('.dactions button[aria-keyshortcuts="e"]')?.focus();
    edited.current = !!editing;
  }, [editing]);

  // The delete leaves with the button that had the focus.
  useEffect(() => {
    if (deleted && document.activeElement === document.body) root.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [!!deleted]);

  // A disabled or hidden action takes no key; a disabled one says why beside it.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const shortcut = !event.defaultPrevented && shortcutOf(event.nativeEvent);
    const button = shortcut && [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".dactions button[aria-keyshortcuts]")].find((b) => b.getAttribute("aria-keyshortcuts") === shortcut);
    if (!button) return;
    event.preventDefault();
    button.click();
  };
  // The label of the list's health comes first, so both say the same, but for a deletion. Its status shows when the
  // object reports none of its own, such as an HPA at its maximum, or when it finds a problem that status misses, such
  // as a Ready Certificate that is late to renew.
  const own = object && summaryStatus(object);
  const { status: health, label, problem } = detail?.health ?? { status: "ok", problem: false };
  const listed = { status: health, reason: label };
  const summary = !object ? undefined : own?.status === "term" ? own : label ? listed : own && !(problem && own.status === "ok") ? own : health !== "ok" ? listed : undefined;
  const refs = object ? related(object) : [];
  const guess = detail && guessedOwner(kind, detail.provenance);
  const created = object?.metadata.creationTimestamp;
  const meta = [object?.metadata.namespace, object?.spec?.nodeName, object?.status?.podIP, created && `created ${age(created)} ago`];

  if (editing && edit)
    return (
      <section ref={root} className="detail" aria-label={`${kind} ${name}`} data-view={identity}>
        <Suspense fallback={<OpeningEditor />}>
          <YamlView
            object={editing.object}
            proposed={editing.draft?.object}
            label={`YAML of ${kind} ${name}`}
            edit={editing.draft?.edit ?? edit}
            editing
            onEditing={() => setEditing(undefined)}
            onApplied={() => {
              setView("overview");
              setEditing(undefined);
            }}
          />
        </Suspense>
      </section>
    );

  if (deleted)
    return (
      <section ref={root} className="detail" aria-label={`${kind} ${name}`} data-view={identity} data-region="detail" tabIndex={-1}>
        <DetailHeader kind={kind} name={name} status="term" reason="Deleted" meta={object?.metadata.namespace ? [object.metadata.namespace] : []} />
        {deleted}
      </section>
    );

  return (
    <section ref={root} className="detail" aria-label={`${kind} ${name}`} data-view={identity} data-region="detail" tabIndex={-1} onKeyDown={onKeyDown}>
      <DetailHeader
        kind={kind}
        name={name}
        loading={!object && !error}
        status={summary?.status}
        reason={summary?.reason}
        meta={meta.filter((m): m is string => !!m)}
        actions={typeof actions === "function" ? actions(views) : actions}
        provenance={
          detail && (
            <>
              <ManagedBy
                rows={provenanceRows(detail.provenance)}
                onOpen={(owner) => onOpen(refs.find((ref) => ref.kind === owner.kind && ref.name === owner.name)!)}
              />
              {guess && <Guess owner={guess} onRule={onProvenanceRule} />}
            </>
          )
        }
      />
      {error && (
        <div className="detail-failure">
          <Failure title={`Cannot read ${kind} ${name}`} error={error} note={detail && "Showing it as it was before."} onRetry={() => onRetry?.()} />
        </div>
      )}
      {!detail && !error && (
        <p className="detail-loading faint" role="status">
          Reading {kind} {name}...
        </p>
      )}
      {detail && (
        <Views
          detail={detail}
          label={`${kind} ${name}`}
          refs={refs}
          view={view}
          onView={showView}
          onOpen={onOpen}
          logs={logs?.(logStart)}
          onLogs={
            logs &&
            ((container, previous) => {
              setLogStart({ container, previous });
              showView("logs");
            })
          }
          metrics={metrics}
          config={config}
          relations={relations}
          argoCd={argoCd}
          revisions={revisions?.((draft) => object && setEditing({ object, draft }))}
          edit={edit}
          onEditing={() => object && setEditing({ object })}
          result={result}
          secret={secret}
        />
      )}
    </section>
  );
}

const OpeningEditor = () => (
  <p className="detail-loading faint" role="status">
    Opening the editor...
  </p>
);

/** Says that who manages the object is a guess, so its edits are not guarded, and offers a rule that names it. */
function Guess({ owner, onRule }: { owner: Owner; onRule?: () => void }) {
  return (
    <section className="callout info" aria-label="Provenance guess">
      <StatusIcon status="unk" />
      <div className="c-body">
        <strong>Who manages this is a guess</strong>
        <p>
          {owner.kind ? (
            <>
              Only {owner.source} names {owner.kind}
              {owner.name && ` ${owner.name}`}, with low confidence.
            </>
          ) : (
            <>
              No ownerReference and no known label. The last field manager was <span className="mono">{owner.name}</span>.
            </>
          )}{" "}
          Edits are not guarded.
        </p>
        {onRule && (
          <div className="acts">
            <Button size="sm" onClick={onRule}>
              Add a provenance rule
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

type ViewsProps = {
  detail: Detail;
  label: string;
  refs: Ref[];
  view: string;
  onView: (view: string) => void;
  onOpen: (ref: Ref) => void;
  logs?: ReactNode;
  onLogs?: OpenLogs;
  metrics?: ReactNode;
  config?: ReactNode;
  relations?: Props["relations"];
  argoCd?: Props["argoCd"];
  revisions?: ReactNode;
  edit?: Edit;
  onEditing: () => void;
  result?: ReactNode;
  secret?: SecretAccess;
};

/** The views of a loaded object, one tab each: a new view is one more entry. */
function Views({ detail, label, refs, view, onView, onOpen, logs, onLogs, metrics, config, relations, argoCd, revisions, edit, onEditing, result, secret }: ViewsProps) {
  const views = [
    {
      value: "overview",
      label: "Overview",
      panel: (
        <Overview detail={detail} refs={refs} onOpen={onOpen} onLogs={onLogs} onEvents={() => onView("events")} secret={secret} relations={relations?.(() => onView("relations"))} />
      ),
    },
    ...(revisions ? [{ value: "revisions", label: "Revisions", panel: revisions }] : []),
    ...(metrics ? [{ value: "metrics", label: "Metrics", panel: metrics }] : []),
    ...(detail.object.kind === "Node" && detail.object.apiVersion === "v1"
      ? [
          {
            value: "pods",
            label: "Pods",
            panel: (
              <div className="dbody" tabIndex={0}>
                <Section title="Pods">
                  <Children kind="Pod" group="" items={detail.children} onOpen={onOpen} />
                </Section>
              </div>
            ),
          },
        ]
      : []),
    ...(config ? [{ value: "config", label: "Config", panel: config }] : []),
    {
      value: "yaml",
      label: "YAML",
      panel: (
        <Suspense fallback={<OpeningEditor />}>
          <YamlView object={detail.object} label={`YAML of ${label}`} edit={edit} editing={false} onEditing={onEditing} />
        </Suspense>
      ),
    },
    { value: "events", label: "Events", count: detail.events?.length, panel: <Events events={detail.events} /> },
    ...(argoCd
      ? [
          { value: "diff", label: "Diff", panel: argoCd.diff },
          { value: "history", label: "History", panel: argoCd.history },
        ]
      : []),
    ...(logs ? [{ value: "logs", label: "Logs", panel: logs }] : []),
    ...(relations ? [{ value: "relations", label: "Relations", panel: relations() }] : []),
  ];
  return (
    <Tabs label="Views" tabs={views} value={view} onChange={onView}>
      {result}
      {/* Keyed by view, so another tab leaves a crashed one behind. */}
      <ErrorBoundary key={view}>{views.find(({ value }) => value === view)?.panel}</ErrorBoundary>
    </Tabs>
  );
}

type OverviewProps = { detail: Detail; refs: Ref[]; onOpen: (ref: Ref) => void; onLogs?: OpenLogs; onEvents: () => void; secret?: SecretAccess; relations?: ReactNode };

function Overview({ detail, refs, onOpen, onLogs, onEvents, secret, relations }: OverviewProps) {
  const { metadata, status } = detail.object;
  const events = detail.events ?? [];
  // Newest first from Rust; the sort keeps that order within warnings and within the others.
  const recent = [...events].sort((a, b) => Number(b.type === "Warning") - Number(a.type === "Warning")).slice(0, 3);
  return (
    // Focusable, so the keyboard reaches and scrolls it.
    <div className="dbody" tabIndex={0}>
      <KindSections detail={detail} onOpen={onOpen} secret={secret} onLogs={onLogs} />
      {relations}
      {status?.conditions && status.conditions.length > 0 && (
        <Section title="Conditions">
          <dl className="kv">
            {status.conditions.map((condition) => (
              <div key={condition.type} className="kv-row">
                <dt>{condition.type}</dt>
                <dd title={condition.message}>
                  {condition.status}
                  {condition.reason && ` ${condition.reason}`}
                  {condition.message && <span className="faint"> {condition.message}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      {refs.length > 0 && (
        <Section title="Related">
          <div className="chain">
            {refs.map((ref) => (
              <button key={`${ref.kind}/${ref.name}`} type="button" className="link" onClick={() => onOpen(ref)}>
                <span className="k">{ref.kind}</span> {ref.name}
              </button>
            ))}
          </div>
        </Section>
      )}
      {recent.length > 0 && (
        <Section
          title="Recent events"
          more={
            <button type="button" className="more" aria-label={`All ${events.length} events`} onClick={onEvents}>
              All {events.length}
            </button>
          }
        >
          <EventList events={recent} />
        </Section>
      )}
      <Section title="Metadata">
        <dl className="kv">
          {Object.entries({ Created: metadata.creationTimestamp, UID: metadata.uid }).map(
            ([term, value]) =>
              value && (
                <div key={term} className="kv-row">
                  <dt>{term}</dt>
                  <dd>{value}</dd>
                </div>
              ),
          )}
          {metadata.labels && (
            <div className="kv-row">
              <dt>Labels</dt>
              <dd className="labels">
                {Object.entries(metadata.labels).map(([key, value]) => (
                  <span key={key} className="lbl">
                    {key}={value}
                  </span>
                ))}
              </dd>
            </div>
          )}
          {Object.entries(metadata.annotations ?? {}).map(([key, value]) => (
            <div key={key} className="kv-row">
              <dt title={key}>{key}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  );
}

function Events({ events }: { events: Detail["events"] }) {
  return (
    <div className="dbody" tabIndex={0}>
      <Section title="Events">
        {events === null ? (
          <p className="faint">You cannot list the events of this object.</p>
        ) : events.length === 0 ? (
          <p className="faint">No events.</p>
        ) : (
          <EventList events={events} />
        )}
      </Section>
    </div>
  );
}

function EventList({ events }: { events: ObjectEvent[] }) {
  return (
    <ul className="events">
      {events.map((event, i) => (
        <li key={i} className="evline">
          {event.type === "Warning" ? <StatusIcon status="pend" label="Warning" small /> : <span />}
          <span className="m">
            <b>{event.reason}</b> {event.message}
          </span>
          <span className="faint">
            {age(event.last)}
            {event.count > 1 && ` x${event.count}`}
          </span>
        </li>
      ))}
    </ul>
  );
}
