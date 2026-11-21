import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import type { Resource } from "./Palette";
import { confirmation } from "./safety";
import { Button } from "./components/atoms/Button/Button";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { ResourceDetail, type Detail } from "./components/organisms/ResourceDetail/ResourceDetail";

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

type Props = { resource: Resource; settings?: ClusterSettings; onOpen: (resource: Resource) => void };

/** The detail of one object, read when it opens. */
export function ResourceView({ resource, settings, onOpen }: Props) {
  const { context, group, kind, namespace, name } = resource;
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState<{ busy?: boolean; error?: string }>();
  const [deleted, setDeleted] = useState(false);

  useEffect(() => {
    let current = true;
    invoke<Detail>("resource_detail", { context, group, kind, namespace, name }).then(
      (read) => current && setDetail(read),
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, group, kind, namespace, name]);

  const cluster = displayName(context, settings);
  const environment = environmentOf(context, settings);
  // shortcut: delete is the only action and pods the only kind; #34 adds the others on the same policy.
  const remove = kind === "Pod" && group === "" ? confirmation("delete", "object", environment, settings?.safety) : undefined;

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
        actions={
          deleted ? (
            <span role="status">Deleted</span>
          ) : (
            remove?.allowed &&
            detail && (
              <Button size="sm" variant="danger" onClick={() => setDeleting({})}>
                Delete
              </Button>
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
