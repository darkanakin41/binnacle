import { yaml } from "@codemirror/lang-yaml";
import { foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type KeyBinding } from "@codemirror/view";
import { tags } from "@lezer/highlight";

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

/** What every YAML editor shows: line numbers, folding, search (Ctrl F) and the app's colours, then `keys`. */
export const yamlEditor = (keys: readonly KeyBinding[] = []) => [
  lineNumbers(),
  foldGutter(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  drawSelection(),
  highlightSelectionMatches(),
  search({ top: true }),
  keymap.of([...searchKeymap, ...foldKeymap, ...keys]),
  yaml(),
  syntaxHighlighting(highlight),
  theme,
];
