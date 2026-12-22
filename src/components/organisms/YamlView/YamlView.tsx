import { defaultKeymap } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { stringify } from "yaml";
import type { Denial } from "../../../access";
import { Button } from "../../atoms/Button/Button";
import { ActionButton } from "../../molecules/ActionButton/ActionButton";
import { DeniedActions } from "../../molecules/DeniedActions/DeniedActions";
import { yamlEditor } from "./editor";
import { YamlEdit, type Edit, type Named } from "./YamlEdit";
import "./YamlView.css";

export type { Edit };

type Props = {
  /** The object as the API server returns it. */
  object: unknown;
  /** Names the editor for assistive tech, such as "YAML of Pod web". */
  label: string;
  /** Lets the user edit the object; absent, the YAML stays read-only. */
  edit?: Edit;
  /** Controls the edit mode from outside, such as the Edit YAML action of the detail header. */
  editing?: boolean;
  onEditing?: (editing: boolean) => void;
  /** The version of the object the edit starts from, such as a rollback: it opens on the review of its changes. */
  proposed?: unknown;
  /** An edit was applied, which ends it; absent, it only ends. */
  onApplied?: () => void;
};

/** The object as read-only YAML: highlighted, with folding, search (Ctrl F) and copy, and Edit when `edit` is given. */
export function YamlView({ object, label, edit, proposed, onApplied, ...controlled }: Props) {
  // No line width: long values such as annotations stay on one line, as kubectl prints them.
  const text = useMemo(() => stringify(object, { lineWidth: 0 }), [object]);
  const proposal = useMemo(() => (proposed ? stringify(proposed, { lineWidth: 0 }) : undefined), [proposed]);
  const readAt = useMemo(() => new Date(), [object]);
  const [own, setOwn] = useState(false);
  const editing = controlled.editing ?? own;
  const setEditing = controlled.onEditing ?? setOwn;
  return editing && edit ? (
    <YamlEdit text={text} proposed={proposal} object={object as Named} readAt={readAt} label={label} edit={edit} onClose={() => setEditing(false)} onApplied={onApplied} />
  ) : (
    <Reader text={text} label={label} onEdit={edit && (() => setEditing(true))} denied={edit?.denied} />
  );
}

/** What replaces the part of `before` between the first and the last character that differ from `after`. */
export function changeBetween(before: string, after: string): { from: number; to: number; insert: string } | undefined {
  if (before === after) return undefined;
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let end = 0;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

function Reader({ text, label, onEdit, denied }: { text: string; label: string; onEdit?: () => void; denied?: Denial | null }) {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(undefined);
  const reasonId = useId();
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
          yamlEditor(defaultKeymap),
        ],
      }),
    });
    editor.current = view;
    return () => view.destroy();
  }, [label]);

  // The object changes while it is read: only the part that differs is replaced, which keeps the scroll position, the
  // folds and the selection around them.
  useEffect(() => {
    const { state } = editor.current!;
    const change = changeBetween(state.doc.toString(), text);
    if (change) editor.current!.dispatch({ changes: change });
  }, [text]);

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
        {onEdit && (
          <ActionButton onClick={onEdit} denied={denied ?? null} reasonId={reasonId}>
            Edit
          </ActionButton>
        )}
        <span className="faint" role="status">
          {copied}
        </span>
        {denied && <DeniedActions denied={[{ label: "Edit", denial: denied, reasonId }]} />}
      </div>
      <div className="yaml-editor" ref={parent} />
    </div>
  );
}
