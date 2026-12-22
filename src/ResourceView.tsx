import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ConnectError } from "./App";
import { displayName, environmentOf, type ClusterSettings, type SavedForward } from "./clusters";
import type { Resource } from "./Palette";
import { useDenial, type Denial } from "./access";
import { actionCheck, deletedWith, externalSecretOf, objectActions, rollsOut, type ObjectAction } from "./actions";
import { Button } from "./components/atoms/Button/Button";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { Input } from "./components/atoms/Input/Input";
import { ActionButton } from "./components/molecules/ActionButton/ActionButton";
import { DeniedActions } from "./components/molecules/DeniedActions/DeniedActions";
import { ActionResult } from "./components/molecules/ActionResult/ActionResult";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { PortSelect, type NamedPort } from "./components/molecules/PortSelect/PortSelect";
import { EditGuard } from "./components/molecules/EditGuard/EditGuard";
import { ResourceDetail, type Detail } from "./components/organisms/ResourceDetail/ResourceDetail";
import type { ContainerStatus, Pod } from "./components/organisms/ResourceDetail/Containers";
import { rolledOut, rollout, type Workload } from "./components/organisms/ResourceDetail/Workload";
import { useDeleted } from "./components/organisms/Workspace/pane";
import { apiGroup, type KubeObject } from "./components/organisms/ResourceDetail/summary";
import { containersOf, logPods, selectorOf } from "./logs";
import { PodLogs, type LogTarget } from "./PodLogs";
import { ResourceMetrics } from "./ResourceMetrics";
import { useLiveObject } from "./liveObject";
import { Revisions } from "./RevisionsView";
import type { Revision } from "./revisions";
import { DebugContainer } from "./DebugContainer";
import { DownloadFile, formatSize } from "./DownloadFile";
import { ConfigOrigins, hasConfig } from "./ConfigOrigins";
import { onPath, Relations, useRelations } from "./Relations";
import { ArgoDiff, ArgoHistory } from "./ArgoCd";
import type { ShellTarget } from "./PodShell";
import type { Edit } from "./components/organisms/YamlView/YamlView";
import { secretTimeouts, type SecretAccess } from "./secrets";
import { editGuard } from "./provenance";
import { confirmation } from "./safety";
import type { SettingsAt } from "./Settings";

const PREFIX = "resource:";

/** The workspace view of an object: `resource:<context>/<API group>/<Kind>/<namespace>/<name>`. */
export const resourceView = ({ context, group, kind, namespace, name }: Resource) => `${PREFIX}${[context, group, kind, namespace, name].join("/")}`;

/** The object of a view `resourceView` named, or undefined for another view. A context name may hold slashes. */
export function viewResource(view: string): Resource | undefined {
  if (!view.startsWith(PREFIX)) return undefined;
  const parts = view.slice(PREFIX.length).split("/");
  const [group, kind, namespace, name] = parts.splice(-4);
  return { context: parts.join("/"), group, kind, namespace, name };
}

type Props = {
  resource: Resource;
  /** The tab of the detail it opens at, the Overview when absent. */
  start?: string;
  settings?: ClusterSettings;
  onOpen: (resource: Resource) => void;
  /** Opens the logs of the pods a workload selects. */
  onLogs: (target: LogTarget) => void;
  onShell: (target: ShellTarget) => void;
  /** A forward started from the header; `restore` saves it to start again on launch. */
  onForwarded: (context: string, forward: SavedForward, restore: boolean) => void;
  /** The user deleted the object. */
  onDeleted?: () => void;
  /** Opens the settings of the object's cluster at a section. */
  onSettings: (section: SettingsAt["section"]) => void;
};

/** `button`, when set, labels the header button; `verb` the confirm. */
const LABELS: Record<ObjectAction, { verb: string; done: string; button?: string }> = {
  scale: { verb: "Scale", done: "Scaled" },
  restart: { verb: "Restart", done: "Restarted" },
  run: { verb: "Run", done: "Run started", button: "Run now" },
  suspend: { verb: "Suspend", done: "Suspended" },
  resume: { verb: "Resume", done: "Resumed" },
  renew: { verb: "Renew", done: "Renewal requested", button: "Renew now" },
  refresh: { verb: "Refresh", done: "Refresh requested" },
  sync: { verb: "Sync", done: "Sync requested" },
  cordon: { verb: "Cordon", done: "Cordoned" },
  uncordon: { verb: "Uncordon", done: "Uncordoned" },
  drain: { verb: "Drain", done: "Drained" },
  "force-sync": { verb: "Force sync", done: "Sync requested" },
  delete: { verb: "Delete", done: "Deleted" },
};

const EFFECTS: Record<Exclude<ObjectAction, "scale" | "delete">, string> = {
  restart: "Its rollout replaces the pods, one by one for a rolling update.",
  run: "Creates a Job from its template now, beside its schedule, and opens the logs of the Job.",
  suspend: "It starts no Job on its schedule until it is resumed. A Job in progress goes on.",
  resume: "It starts its Jobs on its schedule again.",
  renew: "cert-manager issues it again now, through a new CertificateRequest. Its Secret gets the new certificate once issued.",
  refresh: "Argo CD compares it with Git again now, rather than at its next poll. Nothing on the cluster changes.",
  sync: "Argo CD applies what Git holds to the cluster now. Your Kubernetes RBAC on Applications allows this; Argo CD projects and roles do not apply.",
  cordon: "Marks the node unschedulable. Its pods keep running.",
  uncordon: "Marks the node schedulable again.",
  drain: "Marks the node unschedulable and evicts its pods but DaemonSet pods. PodDisruptionBudgets are respected.",
  "force-sync": "External Secrets Operator reads the values from the provider again and rewrites the Secret.",
};

/**
 * What an action did at `at`, or its `failure`. `before` is the detail it was run on, so a rollout is read from a later
 * one; `note` says more; `managed` when what deploys the object may undo it.
 */
type Result = { title: string; at: Date; before?: Detail; managed?: boolean; note?: string; failure?: string };

// A StatefulSet or a DaemonSet has no deadline of its own for a rollout, so the detail stops reading one that hangs.
const FOLLOW_MS = 10 * 60_000;

const revisionOf = (detail?: Detail) => detail?.object.metadata.annotations?.["deployment.kubernetes.io/revision"];

/** Both denials of an action that needs two rights: pending while either is, else the first denial. */
const either = (a: Denial | null | undefined, b: Denial | null | undefined) => (a === undefined || b === undefined ? undefined : (a ?? b));

/** The detail of one object, read when it opens and when the object changes, and the actions on it; a pod and a workload have the logs of their pods in a tab. */
export function ResourceView({ resource, start, settings, onOpen, onLogs, onShell, onForwarded, onDeleted, onSettings }: Props) {
  const { context, group, kind, namespace, name } = resource;
  const [detail, setDetail] = useState<Detail>();
  const relations = useRelations(resource);
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState<{ action: ObjectAction; replicas: number; busy?: boolean; error?: string }>();
  const [result, setResult] = useState<Result>();
  const [deleted, setDeleted] = useState<Date>();
  useDeleted(!!deleted);
  // Deleted on the cluster rather than here.
  const [gone, setGone] = useState(false);
  const [reads, setReads] = useState(0);
  const [lastRead, setLastRead] = useState<number>();
  // What a delete takes that the detail does not count, see deletedWith.
  const [owned, setOwned] = useState<number>();
  // The apply of a managed object waits on its confirm.
  const [confirmingApply, setConfirmingApply] = useState<{ force: boolean; revision?: number; resolve: () => void; reject: (refusal: { kind: string; message: string }) => void }>();

  useEffect(() => {
    let current = true;
    invoke<Detail>("resource_detail", { context, group, kind, namespace, name }).then(
      (read) => {
        if (!current) return;
        setDetail(read);
        setError(undefined);
        setLastRead(reads);
      },
      (reason: ConnectError) => {
        if (!current) return;
        setError(reason.message);
        setLastRead(reads);
      },
    );
    return () => {
      current = false;
    };
  }, [context, group, kind, namespace, name, reads]);

  // An Argo CD Application keeps its operation until the controller finishes it. A workload is read until the rollout
  // its last action started ends, and any object until its Pending health ends or counts as a problem.
  const rolling = result?.before && detail && detail !== result.before && rollsOut(group, kind) ? (detail.object as unknown as Workload) : undefined;
  const state = rolling && rollout(rolling);
  const following = state?.status === "pend" && !rolling?.spec.paused && Date.now() - result!.at.getTime() < FOLLOW_MS;
  useLiveObject(resource, {
    active: !deleted,
    reading: lastRead !== reads,
    version: detail?.object.metadata.resourceVersion,
    settling: !!detail?.object.operation || following || (detail?.health.status === "pend" && !detail.health.problem),
    onRead: () => setReads((count) => count + 1),
    onDeleted: () => {
      setDeleted(new Date());
      setGone(true);
    },
  });

  const latest = useRef(detail);
  latest.current = detail;

  const cluster = displayName(context, settings);
  const environment = environmentOf(context, settings);
  const object = detail?.object;
  const selector = object && selectorOf(object);
  const label = `${kind.toLowerCase()}/${name}`;
  const logs = object && selector && { context, namespace, label, selector, containers: containersOf(object) };
  // The safety policy hides what it refuses; RBAC disables it, with why.
  const actions = object ? objectActions(group, kind, object).filter((action) => actionCheck(action, kind, 1, environment, settings?.safety).allowed) : [];
  const offers = (...some: ObjectAction[]) => some.some((action) => actions.includes(action));
  const deleteDenied = useDenial(offers("delete") ? "delete" : undefined, resource);
  const patchDenied = useDenial(offers("restart", "suspend", "resume", "refresh", "cordon", "uncordon", "drain") ? "patch" : undefined, resource);
  const scaleDenied = useDenial(offers("scale") ? "patch" : undefined, resource, "scale");
  const runDenied = useDenial(offers("run") ? "create" : undefined, { context, group: "batch", kind: "Job", namespace, name: "" });
  // Force sync annotates the ExternalSecret, which is the Secret's controller when the detail shows a Secret.
  const externalSecret = object && externalSecretOf(group, kind, object);
  const syncDenied = useDenial(offers("force-sync") ? "patch" : undefined, { context, group: "external-secrets.io", kind: "ExternalSecret", namespace, name: externalSecret ?? "" });
  // An Argo CD sync replaces the Application, as Argo CD's own server does.
  const argoSyncDenied = useDenial(offers("sync") ? "update" : undefined, resource);
  // Renew replaces the status, as cmctl renew does.
  const renewDenied = useDenial(offers("renew") ? "update" : undefined, resource, "status");
  // Drain evicts pods in any namespace through the eviction API.
  const evictDenied = useDenial(offers("drain") ? "create" : undefined, { context, group: "", kind: "Pod", namespace: "", name: "" }, "eviction");
  const denialOf = (action: ObjectAction) =>
    action === "delete"
      ? deleteDenied
      : action === "run"
        ? runDenied
      : action === "scale"
        ? scaleDenied
        : action === "drain"
          ? either(patchDenied, evictDenied)
          : action === "force-sync"
            ? syncDenied
            : action === "renew"
              ? renewDenied
              : action === "sync"
                ? argoSyncDenied
                : patchDenied;
  const isPod = group === "" && kind === "Pod";
  const logsDenied = useDenial(isPod || logs ? "get" : undefined, { context, group: "", kind: "Pod", namespace, name: isPod ? name : "" }, "log");
  const reasonId = useId();
  const guard = useMemo(() => detail && editGuard(detail.object, detail.provenance, detail.argoApplication), [detail]);
  const check = running && actionCheck(running.action, kind, running.replicas, environment, settings?.safety, !!guard);
  // A rollback replaces the pods, as a restart does.
  const applyCheck = confirmation(confirmingApply?.revision !== undefined && !guard && !confirmingApply.force ? "restart" : "apply-managed", "object", environment, settings?.safety);
  // The parent passes a new onOpen on each render; a new edit would load the schema again.
  const open = useRef(onOpen);
  open.current = onOpen;
  const what = kind.toLowerCase();

  // The controller numbers the revision once it has read the change.
  const revision = rolling && revisionOf(detail);

  const readOnly = settings?.safety?.readOnly;
  const editDenied = useDenial(readOnly ? undefined : "update", resource);
  // A shell can change anything, so read-only mode has none; Rust refuses it too.
  const pod = !readOnly && isPod;
  const shellDenied = useDenial(isPod ? "create" : undefined, resource, "exec");
  const shell = pod && object && shellDenied !== undefined && { context, namespace, pod: name, containers: [...containersOf(object), ...runningDebuggers(object)] };
  // A debug container opens a shell too, so it needs both rights. One added to a pod that does not run never starts.
  const debugDenied = either(useDenial(pod ? "patch" : undefined, resource, "ephemeralcontainers"), shellDenied);
  const [debugging, setDebugging] = useState(false);
  // It runs `tar` as a shell runs, but only reads, so read-only mode keeps it.
  const downloads = isPod && object?.status?.phase === "Running";
  const [downloading, setDownloading] = useState(false);
  // A forward changes nothing on the cluster, so read-only mode keeps it. A Service forward goes through its pods.
  const forwardKind = group === "" && (kind === "Pod" || kind === "Service") ? kind : undefined;
  const forwardDenied = useDenial(forwardKind && "create", { context, group: "", kind: "Pod", namespace, name: forwardKind === "Pod" ? name : "" }, "portforward");
  const forwardPorts = useMemo(() => namedPorts(object), [object]);
  // An HPA's range has no field-level edit, so it opens the YAML edit; its target scales from its own detail.
  const scaleTarget =
    group === "autoscaling" && kind === "HorizontalPodAutoscaler" ? (object?.spec as { scaleTargetRef?: { apiVersion: string; kind: string; name: string } } | undefined)?.scaleTargetRef : undefined;
  const [forwarding, setForwarding] = useState<{ port: number; localPort: number; restore: boolean; busy?: boolean; error?: string }>();
  // Values are read only on reveal or copy, and both need get on the Secret.
  const isSecret = group === "" && kind === "Secret";
  const getDenied = useDenial(isSecret ? "get" : undefined, resource);
  const secret = useMemo<SecretAccess | undefined>(
    () =>
      isSecret
        ? {
            reveal: (key) => invoke<string>("reveal_secret", { context, namespace, name, key }),
            copy: (key) => invoke<void>("copy_secret", { context, namespace, name, key, clearAfterMs: secretTimeouts().clipboardMs }),
            denied: getDenied,
          }
        : undefined,
    [isSecret, getDenied, context, namespace, name],
  );
  // The certificate of a Certificate, or of the TLS Secret one issues, is public, but it is read through the Secret
  // path all the same, which needs get on the Secret.
  const certificateSecret =
    group === "cert-manager.io" && kind === "Certificate" ? (object?.spec as { secretName?: string } | undefined)?.secretName : isSecret && detail?.certificate ? name : undefined;
  const certificateDenied = useDenial(certificateSecret ? "get" : undefined, { context, group: "", kind: "Secret", namespace, name: certificateSecret ?? "" });
  const copyCertificate = () =>
    invoke<void>("copy_secret", { context, namespace, name: certificateSecret, key: "tls.crt", clearAfterMs: secretTimeouts().clipboardMs }).then(
      () => setResult({ title: "Certificate copied", at: new Date() }),
      (reason: ConnectError) => setResult({ title: "Certificate not copied", at: new Date(), failure: reason.message }),
    );
  // Apply always goes through the diff and the dry run of the YAML view, as production requires.
  const editOf = (revision?: number): Edit => ({
    secret,
    schema: () => invoke("resource_schema", { context, group, kind }),
    foreignFields: (object) => invoke("foreign_fields", { context, group, kind, namespace, name, object }),
    save: (object, dryRun, force) => {
      // Read again after an apply, so the health and the related objects follow the change too.
      const apply = () =>
        invoke<void>("apply_resource", { context, group, kind, namespace, name, object, force, dryRun }).then(() => {
          if (dryRun) return;
          setResult({ title: revision === undefined ? "Applied" : `Rolled back to revision ${revision}`, at: new Date(), before: latest.current, managed: true });
          setReads((count) => count + 1);
        });
      return dryRun || (!guard && !force && revision === undefined) ? apply() : new Promise<void>((resolve, reject) => setConfirmingApply({ force, revision, resolve, reject })).then(apply);
    },
    reload: () => setReads((count) => count + 1),
    denied: editDenied,
    guard: guard ? (copyPatch) => <EditGuard guard={guard} onOpen={(ref) => open.current({ context, ...ref })} onCopyPatch={copyPatch} /> : undefined,
  });
  const edit = useMemo(
    () => (readOnly ? undefined : editOf()),
    [readOnly, editDenied, secret, context, group, kind, namespace, name, guard],
  );

  // A free local port for the remote one, suggested again as the remote port changes.
  const pickRemote = (port: number) => {
    setForwarding((shown) => shown && { ...shown, port, error: undefined });
    if (port) invoke<number>("suggest_port", { remote: port }).then((localPort) => setForwarding((shown) => shown && (shown.port === port ? { ...shown, localPort } : shown)));
  };
  const openForward = () => {
    setForwarding({ port: NaN, localPort: NaN, restore: true });
    pickRemote(forwardPorts[0]?.port ?? NaN);
  };

  const startForward = () => {
    if (!forwarding || !forwardKind) return;
    const { port, localPort, restore } = forwarding;
    if (![port, localPort].every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)) return setForwarding({ ...forwarding, error: "Enter ports from 1 to 65535." });
    setForwarding({ ...forwarding, busy: true, error: undefined });
    const forward: SavedForward = { namespace, kind: forwardKind, name, port, localPort };
    invoke<SavedForward>("start_forward", { context, forward }).then(
      (started) => {
        setForwarding(undefined);
        onForwarded(context, { ...forward, localPort: started.localPort }, restore);
      },
      (reason: ConnectError) => setForwarding({ ...forwarding, busy: false, error: reason.message }),
    );
  };

  const ask = (action: ObjectAction) => {
    setRunning({ action, replicas: object?.spec?.replicas ?? 1 });
    if (action !== "delete") return;
    // Read again, so the dialog counts what goes now rather than when the detail opened.
    setReads((count) => count + 1);
    setOwned(undefined);
    const id = `${group}/${kind}`;
    if (id === "batch/Job" && selector) logPods(context, namespace, selector, "newest").then((pods) => setOwned(pods.length), () => {});
    if (id !== "apps/Deployment") return;
    // The path leaves out a kind the user may not list, so no ReplicaSet is no count.
    invoke<{ kind: string }[][]>("resource_relations", { context, group, kind, namespace, name }).then(
      (path) => setOwned(path.flat().filter((node) => node.kind === "ReplicaSet").length || undefined),
      () => {},
    );
  };

  // What deploys the object may have created it again under the same name.
  const readAgain = () => {
    setDetail(undefined);
    setError(undefined);
    setResult(undefined);
    setDeleted(undefined);
    setGone(false);
    setReads((count) => count + 1);
  };

  const confirm = () => {
    if (!running) return;
    const { action, replicas } = running;
    if (!Number.isInteger(replicas) || replicas < 0) return setRunning({ ...running, error: "Enter a count of 0 or more." });
    setRunning({ ...running, busy: true });
    const target = { context, group, kind, namespace, name };
    const call =
      action === "scale"
        ? invoke<void>("scale_resource", { ...target, replicas })
        : action === "restart"
          ? invoke<void>("restart_resource", target)
          : action === "run"
            ? invoke<KubeObject>("run_cron_job", { context, namespace, name }).then((job) => {
                const selector = selectorOf(job);
                if (selector) onLogs({ context, namespace, label: `job/${job.metadata.name}`, selector, containers: containersOf(job) });
              })
          : action === "suspend" || action === "resume"
            ? invoke<void>("suspend_cron_job", { context, namespace, name, suspended: action === "suspend" })
          : action === "renew"
            ? invoke<void>("renew_certificate", { context, namespace, name })
          : action === "refresh"
            ? invoke<void>("refresh_application", { context, namespace, name })
          : action === "sync"
            ? invoke<void>("sync_application", { context, namespace, name })
          : action === "delete"
            ? invoke<void>("delete_resource", target)
            : action === "force-sync"
              ? invoke<void>("force_sync", { context, namespace, name: externalSecret })
              : action === "drain"
                ? invoke<void>("drain_node", { context, name })
                : invoke<void>("cordon_node", { context, name, unschedulable: action === "cordon" });
    call.then(
      () => {
        setRunning(undefined);
        if (action === "delete") {
          setDeleted(new Date());
          return onDeleted?.();
        }
        const { done } = LABELS[action];
        setResult({ title: action === "scale" ? `${done} to ${replicas}` : done, at: new Date(), before: latest.current, managed: ["scale", "suspend", "resume"].includes(action) });
        setReads((count) => count + 1);
      },
      (reason: ConnectError) => setRunning({ ...running, error: reason.message }),
    );
  };

  return (
    <>
      <ResourceDetail
        start={start}
        view={resourceView(resource)}
        kind={kind}
        name={name}
        detail={detail}
        error={error}
        onRetry={() => {
          setError(undefined);
          setReads((count) => count + 1);
        }}
        onOpen={(ref) => onOpen({ context, ...ref })}
        logs={
          object && isPod
            ? (start) => (
                <PodLogs
                  context={context}
                  namespace={namespace}
                  label={label}
                  pod={name}
                  // Init containers last, so the logs open on the first app container.
                  containers={[...containersOf(object), ...((object.spec as Partial<Pod["spec"]>).initContainers ?? []).map((init) => init.name)]}
                  container={start?.container}
                  settings={start ? { ...settings?.logs, previous: start.previous } : settings?.logs}
                />
              )
            : logs
              ? () => <PodLogs {...logs} settings={settings?.logs} />
              : undefined
        }
        metrics={
          object &&
          ((group === "" && (kind === "Pod" || kind === "Node")) || (group === "autoscaling" && kind === "HorizontalPodAutoscaler")) && (
            <ResourceMetrics context={context} object={object} settings={settings} onSettings={onSettings} />
          )
        }
        config={
          hasConfig(group, kind) && (
            <ConfigOrigins
              resource={resource}
              version={object?.metadata.resourceVersion}
              onOpen={onOpen}
              restart={
                offers("restart") &&
                patchDenied === null && (
                  <Button size="sm" onClick={() => ask("restart")}>
                    Restart {name}
                  </Button>
                )
              }
            />
          )
        }
        relations={onPath(group, kind) ? (onGraph) => <Relations resource={resource} relations={relations} onOpen={onOpen} app={detail?.argoApplication} onGraph={onGraph} /> : undefined}
        argoCd={
          group === "argoproj.io" && kind === "Application" && settings?.argocd?.url
            ? { diff: <ArgoDiff resource={resource} />, history: <ArgoHistory resource={resource} settings={settings} /> }
            : undefined
        }
        revisions={
          object && group === "apps" && kind === "Deployment"
            ? (review) => (
                <Revisions
                  resource={resource}
                  now={revisionOf(detail)}
                  limit={(object.spec as { revisionHistoryLimit?: number }).revisionHistoryLimit}
                  onRollback={edit && (({ revision, template }: Revision) => review({ object: { ...object, spec: { ...object.spec, template } }, edit: editOf(revision) }))}
                  denied={editDenied}
                  guard={guard && <EditGuard guard={guard} onOpen={(ref) => onOpen({ context, ...ref })} />}
                />
              )
            : undefined
        }
        edit={edit}
        result={
          result && (
            <ActionResult
              status={result.failure ? "fail" : (state?.status ?? "ok")}
              title={revision && revision !== revisionOf(result.before) ? `${result.title} as revision ${revision}` : result.title}
              at={result.at}
              progress={rolling && rolledOut(rolling)}
              onDismiss={() => setResult(undefined)}
            >
              {result.failure ?? result.note}
              {state && `Rollout ${state.label.toLowerCase()}${state.text ? `: ${state.text}` : "."}`}
              {result.managed && guard && (
                <>
                  {state && <br />}
                  {guard.headline}. {guard.text}
                </>
              )}
            </ActionResult>
          )
        }
        deleted={
          deleted && (
            <ActionResult status="ok" title="Deleted" at={deleted} dismiss="Read it again" onDismiss={readAgain}>
              {gone ? "It is gone from the cluster. What manages it may create it again under this name." : "The list may still show it as Terminating, until its grace period and its finalizers end."}
              {guard && ` ${guard.headline}. ${guard.deletion}`}
            </ActionResult>
          )
        }
        secret={secret}
        onProvenanceRule={() => onSettings("provenance")}
        actions={(views) => {
          const gated: { label: string; denied: Denial | null | undefined; reasonId: string }[] = [];
          const gate = (label: string, denied: Denial | null | undefined) => {
            const action = { label, denied, reasonId: `${reasonId}-${gated.length}` };
            gated.push(action);
            return { denied, reasonId: action.reasonId };
          };
          return (
            (logs || views.logs || shell || views.editYaml || scaleTarget || certificateSecret || forwardKind || actions.length > 0) && (
              <>
                {(logs || views.logs) && (
                  // A workload's logs open in a tab beside the detail; a pod's in the Logs tab of the detail.
                  <ActionButton aria-keyshortcuts="l" onClick={logs ? () => onLogs(logs) : views.logs} {...gate("Logs", logsDenied)}>
                    Logs
                  </ActionButton>
                )}
                {shell && (
                  <ActionButton aria-keyshortcuts="s" onClick={() => onShell(shell)} {...gate("Shell", shellDenied)}>
                    Shell
                  </ActionButton>
                )}
                {shell && object?.status?.phase === "Running" && (
                  <ActionButton onClick={() => setDebugging(true)} {...gate("Debug", debugDenied)}>
                    Debug
                  </ActionButton>
                )}
                {downloads && (
                  <ActionButton onClick={() => setDownloading(true)} {...gate("Download file", shellDenied)}>
                    Download file
                  </ActionButton>
                )}
                {views.editYaml && (
                  <ActionButton aria-keyshortcuts="e" onClick={views.editYaml} {...gate("Edit YAML", editDenied)}>
                    Edit YAML
                  </ActionButton>
                )}
                {scaleTarget && views.editYaml && (
                  <ActionButton onClick={views.editYaml} {...gate("Change replica range", editDenied)}>
                    Change replica range
                  </ActionButton>
                )}
                {scaleTarget && (
                  <Button size="sm" variant="ghost" onClick={() => onOpen({ context, group: apiGroup(scaleTarget.apiVersion), kind: scaleTarget.kind, namespace, name: scaleTarget.name })}>
                    Scale target
                  </Button>
                )}
                {forwardKind && object && (
                  <ActionButton aria-keyshortcuts="f" onClick={openForward} {...gate("Port forward", forwardDenied)}>
                    Port forward
                  </ActionButton>
                )}
                {certificateSecret && (
                  <ActionButton onClick={copyCertificate} {...gate("Copy certificate", certificateDenied)}>
                    Copy certificate
                  </ActionButton>
                )}
                {actions.map((action) => {
                  const button = LABELS[action].button ?? LABELS[action].verb;
                  return (
                    <ActionButton
                      key={action}
                      variant={action === "delete" || action === "drain" ? "danger" : undefined}
                      aria-keyshortcuts={action === "delete" ? "Control+D" : undefined}
                      title={action === "delete" ? `Delete ${what} (Ctrl D)` : undefined}
                      onClick={() => ask(action)}
                      {...gate(button, denialOf(action))}
                    >
                      {button}
                    </ActionButton>
                  );
                })}
                <DeniedActions
                  denied={gated.flatMap(({ label, denied, reasonId }) => (denied ? [{ label, denial: denied, reasonId }] : []))}
                  of={gated.length + Number(!!scaleTarget)}
                  namespace={namespace}
                />
              </>
            )
          );
        }}
      />
      {debugging && shell && object && (
        <DebugContainer
          context={context}
          namespace={namespace}
          pod={name}
          containers={containersOf(object)}
          cluster={cluster}
          environment={environment}
          onStarted={(debuggerName) => {
            setDebugging(false);
            onShell({ ...shell, containers: [debuggerName] });
          }}
          onClose={() => setDebugging(false)}
        />
      )}
      {downloading && object && (
        <DownloadFile
          context={context}
          namespace={namespace}
          pod={name}
          containers={[...containersOf(object), ...runningDebuggers(object)]}
          cluster={cluster}
          environment={environment}
          onDone={(path, { size, warning }) => {
            setDownloading(false);
            setResult({ title: `Downloaded ${path}, ${formatSize(size)}`, at: new Date(), note: warning ?? undefined });
          }}
          onClose={() => setDownloading(false)}
        />
      )}
      {forwarding && forwardKind && (
        <ConfirmDialog
          open
          title={`Forward ${what} ${name}`}
          where={
            <span>
              {kind} in <b>{namespace}</b> on <b>{cluster}</b>
            </span>
          }
          env={TAGS[environment]}
          confirmLabel="Start forward"
          confirmVariant="primary"
          busy={forwarding.busy}
          error={forwarding.error}
          onConfirm={startForward}
          onCancel={() => setForwarding(undefined)}
        >
          <label>
            Remote port{" "}
            <PortSelect ports={forwardPorts} value={forwarding.port} onChange={pickRemote} />
          </label>{" "}
          <label>
            Local port{" "}
            <Input
              type="number"
              min={1}
              max={65535}
              value={Number.isNaN(forwarding.localPort) ? "" : forwarding.localPort}
              onChange={(e) => setForwarding({ ...forwarding, localPort: e.target.valueAsNumber, error: undefined })}
            />
          </label>{" "}
          <label>
            <input type="checkbox" checked={forwarding.restore} onChange={(e) => setForwarding({ ...forwarding, restore: e.target.checked })} /> Restore on launch
          </label>
          <br />
          Binds to 127.0.0.1 only.{kind === "Service" && " The forward follows the pods of the service when they restart."}
        </ConfirmDialog>
      )}
      {running && check?.allowed && (
        <ConfirmDialog
          open
          title={`${LABELS[running.action].verb} ${what} ${name}?`}
          where={
            <span>
              {kind} {namespace && <>in <b>{namespace}</b> </>}on <b>{cluster}</b>
            </span>
          }
          env={TAGS[environment]}
          prod={environment === "production"}
          confirmLabel={`${LABELS[running.action].verb} ${what}`}
          typeToConfirm={check.type === "cluster" ? cluster : check.type && name}
          busy={running.busy}
          error={running.error}
          onConfirm={confirm}
          onCancel={() => setRunning(undefined)}
        >
          {running.action === "scale" ? (
            <>
              <label>
                Replicas{" "}
                <Input
                  type="number"
                  min={0}
                  value={Number.isNaN(running.replicas) ? "" : running.replicas}
                  onChange={(e) => setRunning({ ...running, replicas: e.target.valueAsNumber, error: undefined })}
                />
              </label>
              {running.replicas === 0 && " Scaling to 0 stops every pod."}
              {guard && <EditGuard guard={guard} />}
            </>
          ) : running.action === "delete" ? (
            <>
              {deletedWith(group, kind, detail?.children ?? null, owned, object)}
              {guard && <EditGuard guard={{ ...guard, text: guard.deletion }} />}
            </>
          ) : (
            <>
              {EFFECTS[running.action]}
              {(running.action === "suspend" || running.action === "resume") && guard && <EditGuard guard={guard} />}
            </>
          )}
        </ConfirmDialog>
      )}
      {confirmingApply && applyCheck.allowed && (
        <ConfirmDialog
          open
          title={confirmingApply.revision === undefined ? `Apply to a managed ${what}?` : `Roll back ${what} ${name} to revision ${confirmingApply.revision}?`}
          where={
            <span>
              {kind} <span className="mono">{name}</span> {namespace && <>in <b>{namespace}</b> </>}on <b>{cluster}</b>
            </span>
          }
          env={TAGS[environment]}
          prod={environment === "production"}
          confirmLabel={confirmingApply.revision === undefined ? "Apply anyway" : `Roll back ${what}`}
          typeToConfirm={applyCheck.type && name}
          onConfirm={() => {
            confirmingApply.resolve();
            setConfirmingApply(undefined);
          }}
          onCancel={() => {
            confirmingApply.reject({ kind: "cancelled", message: "" });
            setConfirmingApply(undefined);
          }}
        >
          {guard && (
            <>
              <strong>{guard.headline}.</strong> {guard.text}{" "}
            </>
          )}
          {confirmingApply.revision !== undefined && `${EFFECTS.restart} `}
          {confirmingApply.force && "The force takes the fields you changed from the field managers that own them, which may set them back."}
        </ConfirmDialog>
      )}
    </>
  );
}

/** The debug containers of a pod that still run, which a shell can open in again. */
function runningDebuggers(object: KubeObject): string[] {
  const statuses = (object.status as { ephemeralContainerStatuses?: ContainerStatus[] } | undefined)?.ephemeralContainerStatuses ?? [];
  return statuses.filter(({ state }) => state?.running).map(({ name }) => name);
}

/** The ports of a Service, or the container ports of a Pod. */
export function namedPorts(object: KubeObject | undefined): NamedPort[] {
  const spec = object?.spec as { ports?: NamedPort[]; containers?: { ports?: { containerPort: number; name?: string }[] }[] } | undefined;
  return spec?.ports?.map(({ port, name }) => ({ port, name })) ?? spec?.containers?.flatMap((container) => container.ports ?? []).map(({ containerPort, name }) => ({ port: containerPort, name })) ?? [];
}
