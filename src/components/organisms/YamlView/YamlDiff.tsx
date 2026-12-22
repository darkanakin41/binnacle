import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { yamlEditor } from "./editor";
import "./YamlView.css";

// The merge view's own colours are fixed; these follow the theme.
const diffTheme = EditorView.theme({
  "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "var(--soft-fail)" },
  "&.cm-merge-b .cm-changedLine": { backgroundColor: "var(--soft-ok)" },
  "&.cm-merge-a .cm-changedText": { background: "linear-gradient(var(--fail), var(--fail)) bottom / 100% 2px no-repeat" },
  "&.cm-merge-b .cm-changedText": { background: "linear-gradient(var(--ok), var(--ok)) bottom / 100% 2px no-repeat" },
  ".cm-collapsedLines": { color: "var(--fg2)", background: "var(--bg2)" },
});

/** The extensions of one read-only side of a merge view, which assistive tech names `label`. */
export const diffSide = (label: string) => [
  EditorState.readOnly.of(true),
  EditorView.contentAttributes.of({ "aria-label": label, "aria-readonly": "true", tabindex: "0" }),
  yamlEditor(defaultKeymap),
  diffTheme,
];

type Side = { name: string; text: string };

/** Two versions side by side, read-only, with the unchanged lines collapsed; with `onEdit`, `b` is where the edit starts. */
export function YamlDiff({ label, a, b, onEdit }: { label: string; a: Side; b: Side; onEdit?: (text: string) => void }) {
  const edit = useRef(onEdit);
  edit.current = onEdit;
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const merge = new MergeView({
      parent: parent.current!,
      a: { doc: a.text, extensions: diffSide(`${label}, ${a.name}`) },
      b: {
        doc: b.text,
        extensions: edit.current
          ? [
              EditorView.contentAttributes.of({ "aria-label": `${label}, ${b.name}` }),
              history(),
              yamlEditor([...historyKeymap, ...defaultKeymap]),
              diffTheme,
              EditorView.updateListener.of((update) => update.docChanged && edit.current?.(update.state.doc.toString())),
            ]
          : diffSide(`${label}, ${b.name}`),
      },
      collapseUnchanged: edit.current ? undefined : {},
    });
    if (edit.current) merge.b.focus();
    return () => merge.destroy();
  }, [label, a.name, a.text, b.name, b.text]);
  return (
    <div className="yaml">
      <div className="yaml-sides" aria-hidden="true">
        <span className="codehead">{a.name}</span>
        <span className="codehead">{b.name}</span>
      </div>
      <div className="yaml-editor" ref={parent} />
    </div>
  );
}
