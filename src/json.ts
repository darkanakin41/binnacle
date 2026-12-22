/** Whether a log line may be a JSON object, told from its ends alone; `formatJson` tells for sure. */
export const looksLikeJson = (text: string) => text.trimStart().startsWith("{") && text.trimEnd().endsWith("}");

/**
 * `text` with one field or item per line, or undefined when it is not JSON. The values stay as they are written:
 * parsing them would round a long number, such as a trace id.
 */
export function formatJson(text: string): string | undefined {
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  let depth = 0;
  const line = () => `\n${"  ".repeat(depth)}`;
  return tokens
    .map((token, i) => {
      if (token === "{" || token === "[") {
        if ("}]".includes(tokens[i + 1])) return token;
        depth++;
        return token + line();
      }
      if (token === "}" || token === "]") {
        if ("{[".includes(tokens[i - 1])) return token;
        depth--;
        return line() + token;
      }
      return token === "," ? token + line() : token === ":" ? ": " : token;
    })
    .join("");
}
