import type { Resource } from "../../../Palette";

// shortcut: names the resource only; the detail split pane (#19) replaces this view.
export function ResourcePlaceholder({ resource: { kind, name, namespace, context } }: { resource: Resource }) {
  return (
    <p className="lead">
      {kind} <b>{name}</b>
      {namespace && ` in ${namespace}`} on {context}.
    </p>
  );
}
