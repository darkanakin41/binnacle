import { useEffect, useState } from "react";
import { useDenial } from "./access";
import { hasLogs } from "./actions";
import type { Resource } from "./Palette";

const NONE: Resource = { context: "", group: "", kind: "", namespace: "", name: "" };
/** The cursor rests this long on a row before the app reviews what the user may do there, so moving fast asks nothing. */
const REST_MS = 150;

/** The keys of ROW_ACTIONS that apply to an object: none its kind or read-only mode refuses. */
export const rowKeys = ({ group, kind }: Resource, readOnly?: boolean) => [
  ...(hasLogs(group, kind) ? ["l"] : []),
  ...(!readOnly && group === "" && kind === "Pod" ? ["s"] : []),
  ...(readOnly ? [] : ["e"]),
];

/** The keys the user may run on the object of the focused row, once the cursor rests on it and RBAC answered. */
export function useRowKeys(focused: Resource | undefined, readOnly?: boolean): string[] {
  const [resting, setResting] = useState<Resource>();
  useEffect(() => {
    const timer = setTimeout(() => setResting(focused), REST_MS);
    return () => clearTimeout(timer);
  }, [focused]);

  const object = resting ?? NONE;
  const keys = resting ? rowKeys(resting, readOnly) : [];
  const { context, namespace } = object;
  const denied: Record<string, unknown> = {
    l: useDenial(keys.includes("l") ? "get" : undefined, { context, group: "", kind: "Pod", namespace, name: object.kind === "Pod" ? object.name : "" }, "log"),
    s: useDenial(keys.includes("s") ? "create" : undefined, object, "exec"),
    e: useDenial(keys.includes("e") ? "update" : undefined, object),
  };
  return resting === focused ? keys.filter((key) => denied[key] === null) : [];
}
