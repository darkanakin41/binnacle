import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

/** A verb on a resource, as `kubectl auth can-i` names them; no namespace for a cluster-scoped kind, no name for all. */
export type Access = { verb: string; group: string; plural: string; namespace?: string; name?: string };
/** Why the user may not do something, the command that checks it, and what to ask an admin for. */
export type Denial = { reason: string; command: string; request: string };
/** What the `can_i` command answers. `reason` is the authorizer's, often empty on a denial. */
type Verdict = { allowed: boolean; reason: string; plural: string };

// Context names come from the user's kubeconfig; quoting keeps a pasted command one command.
const quote = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export function denial(context: string, access: Access, authorizer = ""): Denial {
  const { verb, group, plural, namespace, name } = access;
  const resource = `${group ? `${plural}.${group}` : plural}${name ? `/${name}` : ""}`;
  const where = namespace ? ` in ${namespace}` : "";
  const command = `kubectl auth can-i ${[verb, resource, ...(namespace ? ["-n", namespace] : []), "--context", context].map(quote).join(" ")}`;
  return {
    reason: `Your user on ${context} may not ${verb} ${resource}${where}.${authorizer ? ` ${authorizer}` : ""}`,
    command,
    request: `Please grant me ${verb} on ${resource}${where} on the cluster ${context}.\nCheck it with: ${command}`,
  };
}

/**
 * Whether the user may `verb` the object, from a SelfSubjectAccessReview the app caches until the context connects
 * again: undefined until the API server answers or without a verb, null when allowed, the denial otherwise. A failed
 * review allows, as the API server still refuses the action itself.
 */
export function useDenial(verb: string | undefined, object: { context: string; group: string; kind: string; namespace: string; name: string }) {
  const { context, group, kind, namespace, name } = object;
  const [denied, setDenied] = useState<Denial | null>();
  useEffect(() => {
    let current = true;
    setDenied(undefined);
    if (!verb) return;
    invoke<Verdict>("can_i", { context, verb, group, kind, namespace, name }).then(
      ({ allowed, reason, plural }) => current && setDenied(allowed ? null : denial(context, { verb, group, plural, namespace: namespace || undefined, name }, reason)),
      () => current && setDenied(null),
    );
    return () => {
      current = false;
    };
  }, [context, verb, group, kind, namespace, name]);
  return denied;
}
