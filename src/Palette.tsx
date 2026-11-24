import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { CommandPalette, type PaletteGroup, type PaletteItem } from "./components/organisms/CommandPalette/CommandPalette";
import { kindIcon } from "./components/organisms/Sidebar/Sidebar";
import { findKinds, groupKinds, kindId, type ServedKind, type SidebarKind } from "./components/organisms/Sidebar/kinds";
import { parseQuery } from "./palette/query";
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
  settings?: AllClusterSettings;
  commands: Command[];
  /** The actions of the selected object, listed in their own group. */
  actions?: DetailActions;
  onOpen: (resource: Resource) => void;
};

const RECENT = "binnacle.palette.recent";
const RECENT_COUNT = 8;

const resourceId = ({ context, group, kind, namespace, name }: Resource) => [context, group, kind, namespace, name].join("/");

function storedRecent(): Resource[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    return [];
  }
}

export function Palette({ open, query: initial = "", onClose, contexts, settings, commands, actions, onOpen }: Props) {
  const [value, setValue] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [recent, setRecent] = useState(storedRecent);
  // Discovery runs once per context; the sidebar_kinds result is reused across searches.
  const kinds = useRef(new Map<string, Promise<SidebarKind[]>>());
  const query = parseQuery(value);
  const searched = query.cluster ? contexts.filter((context) => context.includes(query.cluster!)) : contexts;
  const searching = !query.command && Boolean(query.text || query.kind) && searched.length > 0;

  useEffect(() => {
    setValue(open ? initial : "");
  }, [open, initial]);

  useEffect(() => {
    setFound([]);
    setError(undefined);
    if (!searching) return;
    let current = true;
    setBusy(true);
    const kindsOf = (context: string) => {
      if (!kinds.current.has(context)) {
        const all = invoke<ServedKind[]>("sidebar_kinds", { context }).then((served) => groupKinds(served).all);
        // A failure is not kept, so the next search tries again.
        all.catch(() => kinds.current.delete(context));
        kinds.current.set(context, all);
      }
      return kinds.current.get(context)!;
    };
    const search = async (context: string) => {
      // Without a kind: the cluster's pinned kinds, and always the default pins. Rust skips the kinds it does not serve.
      const pinned = [...new Set([...(settings?.[context]?.pinned ?? []), ...DEFAULT_PINNED])];
      const wanted = query.kind ? findKinds(await kindsOf(context), query.kind).map((kind) => kind.id) : pinned;
      if (wanted.length === 0) return [];
      const objects = await invoke<Omit<Found, "context">[]>("search_resources", {
        context,
        kinds: wanted,
        namespace: query.namespace,
        text: query.text,
      });
      return objects.map((object) => ({ ...object, context }));
    };
    // Waits for a pause in typing, as each search lists every object of the kinds.
    const timer = setTimeout(async () => {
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
  }, [value, searching, searched.join("\n")]);

  const toItem = (resource: Found): PaletteItem => ({
    id: resourceId(resource),
    label: resource.name,
    detail: [resource.kind, resource.namespace, resource.hosts].filter(Boolean).join(" \u00b7 "),
    icon: kindIcon(kindId(resource)),
    health: resource.health ?? undefined,
    cluster: { name: displayName(resource.context, settings?.[resource.context]), environment: environmentOf(resource.context, settings?.[resource.context]) },
  });
  const matching = (list: Command[], prefix: string) =>
    list.filter((command) => command.label.toLowerCase().includes(query.text.toLowerCase())).map(({ id, label, keys }) => ({ id: `${prefix}:${id}`, label, keys }));
  const commandItems = matching(commands, "command");
  const actionGroup = { title: `Actions on the selected ${actions?.kind}`, items: actions ? matching(actions.commands, "action") : [] };
  const groups: PaletteGroup[] =
    value.trim() === ""
      ? [
          { title: "Recent", items: recent.map(toItem) },
          actionGroup,
          { title: "Commands", items: commandItems },
        ]
      : query.command
        ? [actionGroup, { title: "Commands", items: commandItems }]
        : query.text && !query.kind && !query.cluster && !query.namespace
          ? [{ title: "Resources", items: found.map(toItem) }, actionGroup, { title: "Commands", items: commandItems }]
          : [{ title: "Resources", items: found.map(toItem) }];

  const pick = (item: PaletteItem) => {
    onClose();
    const command =
      commands.find(({ id }) => `command:${id}` === item.id) ?? actions?.commands.find(({ id }) => `action:${id}` === item.id);
    if (command) return command.run();
    const hit = [...found, ...recent].find((candidate) => resourceId(candidate) === item.id);
    if (!hit) return;
    // A recent item keeps no health, which would go stale.
    const { context, group, kind, namespace, name } = hit;
    const resource = { context, group, kind, namespace, name };
    const next = [resource, ...recent.filter((other) => resourceId(other) !== item.id)].slice(0, RECENT_COUNT);
    setRecent(next);
    try {
      localStorage.setItem(RECENT, JSON.stringify(next));
    } catch {
      // Without storage the recent items last until the app closes.
    }
    onOpen(resource);
  };

  const scope = query.command
    ? undefined
    : contexts.length === 0
      ? "connect a cluster to search"
      : [query.namespace && `ns ${query.namespace}`, searched.length === 1 ? `in ${searched[0]}` : searched.length ? "in all clusters" : "no cluster matches"]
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
      busy={busy}
      error={error}
      onPick={pick}
      onClose={onClose}
    />
  );
}
