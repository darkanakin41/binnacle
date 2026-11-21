/** A palette query: `>` first runs a command; else `:kind`, `@cluster` and `ns:namespace` narrow the resource search. */
export type Query = { command: boolean; text: string; kind?: string; cluster?: string; namespace?: string };

export function parseQuery(input: string): Query {
  const trimmed = input.trim();
  if (trimmed.startsWith(">")) return { command: true, text: trimmed.slice(1).trim() };
  const query: Query = { command: false, text: "" };
  const words: string[] = [];
  for (const word of trimmed.split(/\s+/)) {
    if (word.startsWith(":")) query.kind = word.slice(1) || undefined;
    else if (word.startsWith("@")) query.cluster = word.slice(1) || undefined;
    else if (word.startsWith("ns:")) query.namespace = word.slice(3) || undefined;
    else if (word) words.push(word);
  }
  query.text = words.join(" ");
  return query;
}
