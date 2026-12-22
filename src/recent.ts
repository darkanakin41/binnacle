import type { Resource } from "./Palette";

/** An object the user opened, and when; ones saved by an older version have no time. */
export type Recent = Resource & { at?: number };

const KEY = "binnacle.palette.recent";
const COUNT = 8;

export const resourceId = ({ context, group, kind, namespace, name }: Resource) => [context, group, kind, namespace, name].join("/");

export function recentResources(): Recent[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

/** Puts an object first in the recent ones, which the empty palette lists. */
export function remember({ context, group, kind, namespace, name }: Resource) {
  const recent: Recent = { context, group, kind, namespace, name, at: Date.now() };
  const others = recentResources().filter((other) => resourceId(other) !== resourceId(recent));
  try {
    localStorage.setItem(KEY, JSON.stringify([recent, ...others].slice(0, COUNT)));
  } catch {
    // Without storage the palette has no recent objects.
  }
}
