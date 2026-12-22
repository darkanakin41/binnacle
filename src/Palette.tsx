import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { ago } from "./components/molecules/ClusterCard/ClusterCard";
import { CommandPalette, type PaletteGroup, type PaletteItem } from "./components/organisms/CommandPalette/CommandPalette";
import { kindIcon } from "./components/organisms/Sidebar/Sidebar";
import { findKinds, groupKinds, HELM_RELEASES, HELM_REPOSITORIES, kindId, OVERVIEW, shortName, type ServedKind, type SidebarKind } from "./components/organisms/Sidebar/kinds";
import { parseQuery } from "./palette/query";
import { recentResources, resourceId } from "./recent";
import { DEFAULT_PINNED, displayName, environmentOf, type AllClusterSettings } from "./clusters";
import type { Status } from "./theme/status";
import type { ConnectError } from "./App";
import type { DetailActions } from "./detailActions";

/** An object the palette found, as `search_resources` returns it, with its context. */
export type Resource = { context: string; group: string; kind: string; namespace: string; name: string };
export type Command = { id: string; label: string; keys?: string[]; run: () => void };
/** A search hit: health is null for a kind whose rows show no status, hosts for an IngressRoute only. */
type Found = Resource & { health?: { status: Status; text: string } | null; hosts?: string | null };

type Props = {
  open: boolean;
  /** The query it opens with. */
  query?: string;
  onClose: () => void;
  /** The connected contexts, searched in this order. */
  contexts: string[];
  /** The context whose kinds it offers, unless the query names another. */
  current?: string;
  settings?: AllClusterSettings;
  commands: Command[];
  /** The actions of the selected object, listed in their own group. */
  actions?: DetailActions;
  onOpen: (resource: Resource) => void;
  /** Opens the list of a kind. */
  onOpenKind: (context: string, kind: SidebarKind) => void;
};

/** The kinds the palette lists above the objects, so a short text does not push the objects out of view. */
const KIND_COUNT = 5;
/** A search in every kind asks this many kinds at once. */
const AT_ONCE = 6;

/** Such as "Pods, Deployments, Services and 3 more". */
function listed(labels: string[]) {
  const shown = labels.length > 4 ? [...labels.slice(0, 3), `${labels.length - 3} more`] : labels;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown.join("");
}

/** Names that start with `text` first, then shorter ones, as `search_resources` orders those of one call. */
const best = (found: Found[], text: string) => {
  const later = ({ name }: Found) => Number(!name.toLowerCase().startsWith(text.toLowerCase()));
  return found.sort((a, b) => later(a) - later(b) || a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, 50);
};

export function Palette({ open, query: initial = "", onClose, contexts, current: shownContext, settings, commands, actions, onOpen, onOpenKind }: Props) {
  const [value, setValue] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Read again each time it opens, as the lists open objects too.
  const recent = useMemo(() => (open ? recentResources() : []), [open]);
  const [now, setNow] = useState(Date.now);
  // The kinds each context serves, once read.
  const [served, setServed] = useState<Record<string, SidebarKind[]>>({});
  // The query the user asked to search in every kind; another query goes back to the pinned ones.
  const [widened, setWidened] = useState<string>();
  // Discovery runs once per context; the sidebar_kinds result is reused across searches.
  const kinds = useRef(new Map<string, Promise<SidebarKind[]>>());
  const query = parseQuery(value);
  const searched = query.cluster ? contexts.filter((context) => context.includes(query.cluster!)) : contexts;
  const everywhere = widened === value;
  const searching = !query.command && Boolean(query.text || query.kind) && searched.length > 0;

  useEffect(() => {
    setValue(open ? initial : "");
    setWidened(undefined);
    setNow(Date.now());
  }, [open, initial]);

  const kindsOf = (context: string) => {
    if (!kinds.current.has(context)) {
      const all = invoke<ServedKind[]>("sidebar_kinds", { context }).then((served) => groupKinds(served).all);
      // A failure is not kept, so the next search tries again.
      all.then(
        (read) => setServed((before) => ({ ...before, [context]: read })),
        () => kinds.current.delete(context),
      );
      kinds.current.set(context, all);
    }
    return kinds.current.get(context)!;
  };
  // Without a kind: the cluster's pinned kinds, and always the default pins. Rust skips the kinds it does not serve.
  const pinnedOf = (context: string) => [...new Set([...(settings?.[context]?.pinned ?? []), ...DEFAULT_PINNED])];
  const kindsShownOf = query.cluster ? searched[0] : (shownContext ?? contexts[0]);

  useEffect(() => {
    if (open) contexts.forEach(kindsOf);
  }, [open, contexts.join("\n")]);

  useEffect(() => {
    setFound([]);
    setError(undefined);
    if (!searching) return;
    let current = true;
    setBusy(true);
    const find = async (context: string, wanted: string[]) => {
      if (wanted.length === 0) return [];
      const objects = await invoke<Omit<Found, "context">[]>("search_resources", {
        context,
        kinds: wanted,
        namespace: query.namespace,
        text: query.text,
      });
      return objects.map((object) => ({ ...object, context }));
    };
    const search = async (context: string) =>
      find(context, query.kind ? findKinds(await kindsOf(context), query.kind).map((kind) => kind.id) : pinnedOf(context));
    // One call per kind, a few at a time: a list that fails takes no other kind with it, and hits show as they come.
    const searchEverywhere = async () => {
      const read = await Promise.all(searched.map(kindsOf));
      const waiting = searched.flatMap((context, i) => read[i].filter((kind) => !kind.locked).map((kind) => ({ context, kind })));
      const hits: Found[] = [];
      const failed: string[] = [];
      const next = async (): Promise<void> => {
        const ask = waiting.shift();
        if (!ask || !current) return;
        try {
          hits.push(...(await find(ask.context, [ask.kind.id])));
          if (current) setFound(best([...hits], query.text));
        } catch {
          failed.push(ask.kind.label);
        }
        return next();
      };
      await Promise.all(Array.from({ length: AT_ONCE }, next));
      if (current && failed.length > 0) setError(`Could not search ${listed([...new Set(failed)])}.`);
    };
    // Waits for a pause in typing, as each search lists every object of the kinds.
    const timer = setTimeout(async () => {
      if (everywhere) {
        await searchEverywhere().catch((reason: ConnectError) => current && setError(reason.message ?? String(reason)));
        if (current) setBusy(false);
        return;
      }
      const results = await Promise.allSettled(searched.map(search));
      if (!current) return;
      setFound(results.flatMap((result) => (result.status === "fulfilled" ? result.value : [])));
      const failed = results.flatMap((result, i) =>
        result.status === "rejected" ? `${searched[i]}: ${(result.reason as ConnectError).message ?? result.reason}` : [],
      );
      setError(failed.length > 0 ? failed.join("; ") : undefined);
      setBusy(false);
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
      setBusy(false);
    };
    // The query fields and the searched contexts decide the search; `value` changes with them.
  }, [value, searching, everywhere, searched.join("\n")]);

  const toItem = (resource: Found & { at?: number }): PaletteItem => ({
    id: resourceId(resource),
    label: resource.name,
    detail: [resource.kind, resource.namespace, resource.hosts, resource.at && ago(resource.at, now)].filter(Boolean).join(" \u00b7 "),
    icon: kindIcon(kindId(resource)),
    health: resource.health ?? undefined,
    cluster: { name: displayName(resource.context, settings?.[resource.context]), environment: environmentOf(resource.context, settings?.[resource.context]) },
  });
  const matching = (list: Command[], prefix: string) =>
    list.filter((command) => command.label.toLowerCase().includes(query.text.toLowerCase())).map(({ id, label, keys }) => ({ id: `${prefix}:${id}`, label, keys }));
  const commandItems = matching(commands, "command");
  const actionGroup = { title: `Actions on the selected ${actions?.kind}`, items: actions ? matching(actions.commands, "action") : [] };
  const plain = !query.kind && !query.namespace;
  // A kind typed as `:pod` alone lists its objects first; its list is one row further.
  const kindText = plain ? query.text : query.text || query.namespace ? "" : query.kind;
  const kindItems =
    kindText && kindsShownOf
      ? findKinds(groupKinds([OVERVIEW, HELM_RELEASES, HELM_REPOSITORIES]).all.concat(served[kindsShownOf] ?? []), kindText)
          .slice(0, KIND_COUNT)
          .map((kind) => ({
            id: `kind:${kind.id}`,
            label: kind.label,
            // The full name where the label is the short one, such as PDBs.
            detail: ["Kind", !kind.label.startsWith(kind.kind.slice(0, -1)) && kind.kind, shortName(kind.id), kind.group].filter(Boolean).join(" \u00b7 "),
            icon: kindIcon(kind.id),
            kind,
          }))
      : [];
  const kindGroup = { title: "Kinds", items: kindItems };
  const objects = { title: "Objects", items: found.map(toItem) };
  const groups: PaletteGroup[] =
    value.trim() === ""
      ? [
          { title: "Recent", items: recent.map(toItem) },
          actionGroup,
          { title: "Commands", items: commandItems },
        ]
      : query.command
        ? [actionGroup, { title: "Commands", items: commandItems }]
        : plain
          ? [kindGroup, objects, ...(query.cluster ? [] : [actionGroup, { title: "Commands", items: commandItems }])]
          : [objects, kindGroup];

  const pick = (item: PaletteItem) => {
    onClose();
    const command =
      commands.find(({ id }) => `command:${id}` === item.id) ?? actions?.commands.find(({ id }) => `action:${id}` === item.id);
    if (command) return command.run();
    const kind = kindItems.find(({ id }) => id === item.id);
    if (kind) return onOpenKind(kindsShownOf!, kind.kind);
    const hit = [...found, ...recent].find((candidate) => resourceId(candidate) === item.id);
    if (!hit) return;
    const { context, group, kind: hitKind, namespace, name } = hit;
    onOpen({ context, group, kind: hitKind, namespace, name });
  };

  const labelsOf = (context: string) => {
    const all = (served[context] ?? []).filter((kind) => !kind.locked);
    if (query.kind) return findKinds(all, query.kind).map(({ label }) => label);
    return pinnedOf(context).flatMap((id) => all.find((kind) => kind.id === id)?.label ?? []);
  };
  const covered = listed([...new Set(searched.flatMap(labelsOf))]);
  const allKinds = new Set(searched.flatMap((context) => (served[context] ?? []).filter((kind) => !kind.locked).map(({ id }) => id))).size;

  const scope = query.command
    ? undefined
    : contexts.length === 0
      ? "connect a cluster to search"
      : [query.namespace && `ns ${query.namespace}`, searched.length === 1 ? `in ${displayName(searched[0], settings?.[searched[0]])}` : searched.length ? "in all clusters" : "no cluster matches"]
          .filter(Boolean)
          .join(" ");

  return (
    <CommandPalette
      open={open}
      value={value}
      onChange={setValue}
      groups={groups}
      highlight={query.text || undefined}
      scope={scope}
      covered={searching && (everywhere || covered) ? `${busy ? "Searching" : "Searched"} ${everywhere ? `all ${allKinds} kinds` : covered}.` : undefined}
      widen={searching && query.text && !everywhere && allKinds > 0 ? { label: `Search all ${allKinds} kinds`, run: () => setWidened(value) } : undefined}
      busy={busy}
      error={error}
      onPick={pick}
      onClose={onClose}
    />
  );
}
