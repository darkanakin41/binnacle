const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON merge patch (RFC 7386) that turns `from` into `to`: changed fields, removed ones as null, lists whole. */
export function mergePatch(from: unknown, to: unknown): unknown {
  if (!isMap(from) || !isMap(to)) return to;
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(from)) if (!(key in to)) patch[key] = null;
  for (const [key, value] of Object.entries(to)) {
    if (!(key in from)) {
      patch[key] = value;
      continue;
    }
    const part = mergePatch(from[key], value);
    const same = isMap(from[key]) && isMap(value) ? Object.keys(part as object).length === 0 : JSON.stringify(from[key]) === JSON.stringify(value);
    if (!same) patch[key] = part;
  }
  return patch;
}
