import { isMap, isScalar, isSeq, parseDocument, type Node } from "yaml";

/** A problem in the edited text, at the characters `from` to `to`. */
export type Problem = { from: number; to: number; message: string };

type Schema = {
  $ref?: string;
  allOf?: Schema[];
  oneOf?: Schema[];
  type?: string;
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  items?: Schema;
  required?: string[];
  "x-kubernetes-int-or-string"?: boolean;
  "x-kubernetes-preserve-unknown-fields"?: boolean;
  "x-kubernetes-group-version-kind"?: { group: string; version: string; kind: string }[];
};

/** An OpenAPI v3 document as `resource_schema` returns it. */
export type OpenApi = { components?: { schemas?: Record<string, Schema> } };

/** Whether `node` is a scalar of the OpenAPI `type`; true for a type it does not check. */
function scalarIs(node: Node, type: string): boolean {
  const value = isScalar(node) ? node.value : undefined;
  const is: Record<string, boolean> = { string: typeof value === "string", boolean: typeof value === "boolean", number: typeof value === "number", integer: Number.isInteger(value) };
  return is[type] ?? true;
}

/** The schema of `apiVersion` and `kind` in `openApi`, when it has one. */
export function schemaOf(openApi: OpenApi | undefined, apiVersion?: string, kind?: string): Schema | undefined {
  const [group, version] = apiVersion?.includes("/") ? apiVersion.split("/") : ["", apiVersion];
  return Object.values(openApi?.components?.schemas ?? {}).find((schema) =>
    schema["x-kubernetes-group-version-kind"]?.some((gvk) => gvk.group === group && gvk.version === version && gvk.kind === kind),
  );
}

/**
 * The YAML errors of `text`, then, when `openApi` describes its apiVersion and kind, where it breaks that schema:
 * unknown fields, wrong types and missing required fields.
 * shortcut: enum, format and pattern constraints are left to the server dry run.
 */
export function problems(text: string, openApi?: OpenApi): Problem[] {
  const document = parseDocument(text);
  if (document.errors.length > 0) return document.errors.map(({ pos: [from, to], message }) => ({ from, to, message: message.split("\n")[0] }));
  const root = document.contents;
  const schemas = openApi?.components?.schemas;
  if (!schemas || !isMap(root)) return [];
  const { apiVersion, kind } = document.toJS() as { apiVersion?: string; kind?: string };
  const schema = schemaOf(openApi, apiVersion, kind);
  if (!schema) return [];

  const found: Problem[] = [];
  const at = (node: Node, message: string) => found.push({ from: node.range![0], to: node.range![1], message });
  const resolve = (schema: Schema): Schema => {
    const { $ref, allOf, ...rest } = schema;
    if ($ref) return resolve({ ...schemas[$ref.replace("#/components/schemas/", "")], ...rest });
    return allOf ? allOf.map(resolve).reduce((all, part) => ({ ...all, ...part }), rest) : rest;
  };
  const check = (node: Node | null, raw: Schema, path: string) => {
    const schema = resolve(raw);
    // A null value means unset to the API server.
    if (!node || (isScalar(node) && node.value === null) || schema["x-kubernetes-preserve-unknown-fields"]) return;
    const choices = schema["x-kubernetes-int-or-string"] ? ["integer", "string"] : schema.oneOf?.map((choice) => resolve(choice).type ?? "");
    if (choices) {
      if (!choices.some((type) => scalarIs(node, type))) at(node, `${path}: expected ${choices.join(" or ")}`);
      return;
    }
    if (schema.type === "object" || schema.properties) {
      if (!isMap(node)) return at(node, `${path}: expected object`);
      for (const pair of node.items) {
        const key = isScalar(pair.key) ? String(pair.key.value) : "";
        const field = schema.properties?.[key] ?? (typeof schema.additionalProperties === "object" ? schema.additionalProperties : undefined);
        if (field) check(pair.value as Node | null, field, `${path}.${key}`);
        else if (!schema.additionalProperties) at(pair.key as Node, `Unknown field ${path}.${key}`);
      }
      for (const required of schema.required ?? []) if (!node.has(required)) at(node, `${path} is missing ${required}`);
    } else if (schema.type === "array") {
      if (!isSeq(node)) return at(node, `${path}: expected list`);
      node.items.forEach((item, i) => schema.items && check(item as Node, schema.items, `${path}[${i}]`));
    } else if (schema.type && !scalarIs(node, schema.type)) {
      at(node, `${path}: expected ${schema.type}`);
    }
  };
  check(root, schema, kind ?? "");
  return found;
}
