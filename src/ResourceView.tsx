import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useMemo, useState } from "react";
import type { ConnectError } from "./App";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import type { Resource } from "./Palette";
import { useDenial } from "./access";
import { confirmation } from "./safety";
import { Button } from "./components/atoms/Button/Button";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { AccessDenied } from "./components/molecules/AccessDenied/AccessDenied";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { ResourceDetail, type Detail } from "./components/organisms/ResourceDetail/ResourceDetail";
import { containersOf, selectorOf } from "./logs";
import { PodLogs, type LogTarget } from "./PodLogs";
import type { ShellTarget } from "./PodShell";
import type { Edit } from "./components/organisms/YamlView/YamlView";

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
  settings?: ClusterSettings;
  onOpen: (resource: Resource) => void;
  /** Opens the logs of the pods a workload selects. */
  onLogs: (target: LogTarget) => void;
  onShell: (target: ShellTarget) => void;
};

/** The detail of one object, read when it opens; a pod's has its logs, a workload's opens the logs of its pods. */
export function ResourceView({ resource, settings, onOpen, onLogs, onShell }: Props) {
  const { context, group, kind, namespace, name } = resource;
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState<{ busy?: boolean; error?: string }>();
  const [deleted, setDeleted] = useState(false);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let current = true;
    invoke<Detail>("resource_detail", { context, group, kind, namespace, name }).then(
      (read) => current && setDetail(read),
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, group, kind, namespace, name, reads]);

  const cluster = displayName(context, settings);
  const environment = environmentOf(context, settings);
  // shortcut: delete is the only action and pods the only kind; #34 adds the others on the same policy.
  const remove = kind === "Pod" && group === "" ? confirmation("delete", "object", environment, settings?.safety) : undefined;
  const object = detail?.object;
  const selector = object && selectorOf(object);
  const label = `${kind.toLowerCase()}/${name}`;
  const logs = object && selector && { context, namespace, label, selector, containers: containersOf(object) };
  // The safety policy hides what it refuses; RBAC disables it, with why.
  const deleteDenied = useDenial(remove?.allowed ? "delete" : undefined, resource);
  const canDelete = remove?.allowed && detail && deleteDenied !== undefined;
  const reasonId = useId();

  const readOnly = settings?.safety?.readOnly;
  const editDenied = useDenial(readOnly ? undefined : "update", resource);
  // A shell can change anything, so read-only mode has none; Rust refuses it too.
  const pod = !readOnly && group === "" && kind === "Pod";
  const shellDenied = useDenial(pod ? "create" : undefined, resource, "exec");
  const shell = pod && object && shellDenied !== undefined && { context, namespace, pod: name, containers: containersOf(object) };
  const shellReasonId = useId();
  // Apply always goes through the diff and the dry run of the YAML view, as production requires.
  const edit = useMemo<Edit | undefined>(
    () =>
      readOnly
        ? undefined
        : {
            schema: () => invoke("resource_schema", { context, group, kind }),
            save: (object, dryRun) =>
              // Read again after an apply, so the health and the related objects follow the change too.
              invoke<void>("apply_resource", { context, group, kind, namespace, name, object, dryRun }).then(() => {
                if (!dryRun) setReads((count) => count + 1);
              }),
            reload: () => setReads((count) => count + 1),
            denied: editDenied,
          },
    [readOnly, editDenied, context, group, kind, namespace, name],
  );

  const confirmDelete = () => {
    setDeleting({ busy: true });
    invoke<void>("delete_resource", { context, group, kind, namespace, name }).then(
      () => {
        setDeleting(undefined);
        setDeleted(true);
      },
      (reason: ConnectError) => setDeleting({ error: reason.message }),
    );
  };

  return (
    <>
      <ResourceDetail
        kind={kind}
        name={name}
        detail={detail}
        error={error}
        onOpen={(ref) => onOpen({ context, ...ref })}
        logs={
          object &&
          group === "" &&
          kind === "Pod" && <PodLogs context={context} namespace={namespace} label={label} pod={name} containers={containersOf(object)} settings={settings?.logs} />
        }
        edit={edit}
        actions={
          deleted ? (
            <span role="status">Deleted</span>
          ) : (
            (logs || shell || canDelete) && (
              <>
                {logs && (
                  <Button size="sm" onClick={() => onLogs(logs)}>
                    Logs
                  </Button>
                )}
                {shell && (
                  <Button size="sm" onClick={() => onShell(shell)} disabled={!!shellDenied} aria-describedby={shellDenied ? shellReasonId : undefined}>
                    Shell
                  </Button>
                )}
                {shell && shellDenied && <AccessDenied denial={shellDenied} reasonId={shellReasonId} />}
                {canDelete && (
                  <Button size="sm" variant="danger" onClick={() => setDeleting({})} disabled={!!deleteDenied} aria-describedby={deleteDenied ? reasonId : undefined}>
                    Delete
                  </Button>
                )}
                {canDelete && deleteDenied && <AccessDenied denial={deleteDenied} reasonId={reasonId} />}
              </>
            )
          )
        }
      />
      {remove?.allowed && (
        <ConfirmDialog
          open={deleting !== undefined}
          title={`Delete ${kind.toLowerCase()} ${name}?`}
          where={
            <span>
              {kind} in <b>{namespace}</b> on <b>{cluster}</b>
            </span>
          }
          env={TAGS[environment]}
          prod={environment === "production"}
          confirmLabel={`Delete ${kind.toLowerCase()}`}
          typeToConfirm={remove.type === "cluster" ? cluster : remove.type && name}
          busy={deleting?.busy}
          error={deleting?.error}
          onConfirm={confirmDelete}
          onCancel={() => setDeleting(undefined)}
        >
          Its controller, if any, creates a replacement. Its logs are lost.
        </ConfirmDialog>
      )}
    </>
  );
}
