import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

/**
 * A verb on a resource, as `kubectl auth can-i` names them; no namespace for a cluster-scoped kind, no name for all.
 * `subresource` is such as `exec` for pods/exec.
 */
export type Access = { verb: string; group: string; plural: string; namespace?: string; name?: string; subresource?: string };
/** Why the user may not do something, the command that checks it, and what to ask an admin for. */
export type Denial = { reason: string; command: string; request: string };
/** What the `can_i` command answers. `reason` is the authorizer's, often empty on a denial. */
type Verdict = { allowed: boolean; reason: string; plural: string };

// Context names come from the user's kubeconfig; quoting keeps a pasted command one command.
const quote = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export function denial(context: string, access: Access, authorizer = ""): Denial {
  const { verb, group, plural, namespace, name, subresource } = access;
  const resource = `${group ? `${plural}.${group}` : plural}${name ? `/${name}` : ""}`;
  const shown = subresource ? `${resource}/${subresource}` : resource;
  const where = namespace ? ` in ${namespace}` : "";
  const words = [verb, resource, ...(subresource ? [`--subresource=${subresource}`] : []), ...(namespace ? ["-n", namespace] : []), "--context", context];
  const command = `kubectl auth can-i ${words.map(quote).join(" ")}`;
  return {
    reason: `Your user on ${context} may not ${verb} ${shown}${where}.${authorizer ? ` ${authorizer}` : ""}`,
    command,
    request: `Please grant me ${verb} on ${shown}${where} on the cluster ${context}.\nCheck it with: ${command}`,
  };
}

type Reviewed = { context: string; group: string; kind: string; namespace: string; name: string };

/**
 * Why the user may not `verb` the object, null when they may, from a SelfSubjectAccessReview the app caches until the
 * context connects again. A failed review allows, as the API server still refuses the action itself. `subresource` is
 * such as `exec`.
 */
export function reviewAccess(verb: string, { context, group, kind, namespace, name }: Reviewed, subresource = ""): Promise<Denial | null> {
  return invoke<Verdict>("can_i", { context, verb, group, kind, namespace, name, subresource }).then(
    ({ allowed, reason, plural }) =>
      allowed ? null : denial(context, { verb, group, plural, namespace: namespace || undefined, name, subresource: subresource || undefined }, reason),
    () => null,
  );
}

/** `reviewAccess` of the object now shown: undefined until the API server answers or without a verb. */
export function useDenial(verb: string | undefined, object: Reviewed, subresource = "") {
  const { context, group, kind, namespace, name } = object;
  const [denied, setDenied] = useState<Denial | null>();
  useEffect(() => {
    let current = true;
    setDenied(undefined);
    if (!verb) return;
    reviewAccess(verb, { context, group, kind, namespace, name }, subresource).then((denied) => current && setDenied(denied));
    return () => {
      current = false;
    };
  }, [context, verb, group, kind, namespace, name, subresource]);
  return denied;
}
