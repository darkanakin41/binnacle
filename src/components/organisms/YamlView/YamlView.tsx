import { defaultKeymap } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useMemo, useRef, useState } from "react";
import { stringify } from "yaml";
import { Button } from "../../atoms/Button/Button";
import "./YamlView.css";

// The YAML parser tags keys and scalars, not numbers or booleans, so only keys and comments take a colour of their own.
const highlight = HighlightStyle.define([
  { tag: tags.definition(tags.propertyName), color: "var(--synkey)" },
  { tag: [tags.lineComment, tags.separator, tags.punctuation, tags.meta], color: "var(--fg3)" },
]);

// The theme is a CodeMirror one so it outranks the base theme's light and dark defaults.
const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--fg)", backgroundColor: "var(--bg0)", fontSize: "var(--t12)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.6" },
  ".cm-gutters": { backgroundColor: "var(--bg0)", color: "var(--fg3)", border: "none" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--bg2)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--soft-accent)" },
  ".cm-selectionMatch, .cm-searchMatch": { backgroundColor: "var(--soft-pend)" },
  ".cm-searchMatch-selected": { outline: "1px solid var(--pend)" },
  ".cm-panels": { backgroundColor: "var(--bg1)", color: "var(--fg)", borderColor: "var(--line)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-textfield, .cm-button": { font: "var(--t12) var(--sans)", color: "var(--fg)", backgroundColor: "var(--bg2)", backgroundImage: "none", border: "1px solid var(--line)", borderRadius: "var(--r1)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--bg3)", color: "var(--fg2)", border: "none" },
});

type Props = {
  /** The object as the API server returns it. */
  object: unknown;
  /** Names the editor for assistive tech, such as "YAML of Pod web". */
  label: string;
};

/** The object as read-only YAML: highlighted, with folding, search (Ctrl F) and copy. */
export function YamlView({ object, label }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  // No line width: long values such as annotations stay on one line, as kubectl prints them.
  const text = useMemo(() => stringify(object, { lineWidth: 0 }), [object]);
  const [copied, setCopied] = useState<"Copied" | "Copy failed">();

  useEffect(() => {
    const view = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          // An explicit tabindex tells axe the scroller holds focusable content.
          EditorView.contentAttributes.of({ "aria-label": label, "aria-readonly": "true", tabindex: "0" }),
          lineNumbers(),
          foldGutter(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          drawSelection(),
          highlightSelectionMatches(),
          search({ top: true }),
          keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap]),
          yaml(),
          syntaxHighlighting(highlight),
          theme,
        ],
      }),
    });
    return () => view.destroy();
  }, [text, label]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("Copied"),
      () => setCopied("Copy failed"),
    );

  return (
    <div className="yaml">
      <div className="yaml-bar">
        <Button size="sm" onClick={copy}>
          Copy
        </Button>
        <span className="faint" role="status">
          {copied}
        </span>
      </div>
      <div className="yaml-editor" ref={parent} />
    </div>
  );
}
