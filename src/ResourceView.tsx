import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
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

/** The detail of one object, read when it opens. */
export function ResourceView({ resource, onOpen }: { resource: Resource; onOpen: (resource: Resource) => void }) {
  const { context, group, kind, namespace, name } = resource;
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();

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

  return <ResourceDetail kind={kind} name={name} detail={detail} error={error} onOpen={(ref) => onOpen({ context, ...ref })} />;
}
