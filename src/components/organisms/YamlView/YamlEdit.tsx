import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { forceLinting, lintGutter, linter } from "@codemirror/lint";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { parse } from "yaml";
import { Button } from "../../atoms/Button/Button";
import { AccessDenied } from "../../molecules/AccessDenied/AccessDenied";
import type { Denial } from "../../../access";
import { changedKeys, editedValue, maskedSecret, useRevealed, type SecretAccess, type SecretObject } from "../../../secrets";
import { yamlEditor } from "./editor";
import { problems, type OpenApi } from "./schema";

/** How the YAML view reaches the cluster. Both functions reject with the reason the app or the API server gave. */
export type Edit = {
  /** The OpenAPI v3 document that holds the schema of the kind. */
  schema: () => Promise<unknown>;
  /**
   * Replaces the object with the edited one; a dry run only checks it. "conflict" means it changed since the read,
   * "cancelled" that the user declined the confirm of a managed object.
   */
  save: (object: unknown, dryRun: boolean) => Promise<void>;
  /** Reads the live object again. */
  reload: () => void;
  /** RBAC denies the user an update: Edit shows disabled, with why. */
  denied?: Denial | null;
  /** For a Secret: the diff masks every value and reveals the live value of a changed key on request. */
  secret?: SecretAccess;
  /** Warns that what manages the object overwrites the change; Apply then asks for a confirm. */
  guard?: ReactNode;
};

type Review = { text: string; object: unknown; live: string; edited: string; changed: string[] };

type Refusal = { kind: string; message: string };
type Check = { state: "running" | "passed" } | { state: "refused"; refusal: Refusal };

// The merge view's own colours are fixed; these follow the theme.
const diffTheme = EditorView.theme({
  "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "var(--soft-fail)" },
  "&.cm-merge-b .cm-changedLine": { backgroundColor: "var(--soft-ok)" },
  "&.cm-merge-a .cm-changedText": { background: "linear-gradient(var(--fail), var(--fail)) bottom / 100% 2px no-repeat" },
  "&.cm-merge-b .cm-changedText": { background: "linear-gradient(var(--ok), var(--ok)) bottom / 100% 2px no-repeat" },
  ".cm-collapsedLines": { color: "var(--fg2)", background: "var(--bg2)" },
});

type Props = { text: string; label: string; edit: Edit; onClose: () => void };

/**
 * Edits the YAML `text` of an object with schema checks, then reviews it: the live and the edited version side by
 * side, and a server dry run. Apply is possible only once the dry run passed.
 * shortcut: the edit is lost when the view closes or the detail switches tab; keep drafts when users ask for it.
 */
export function YamlEdit({ text, label, edit, onClose }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const draft = useRef(text);
  const schema = useRef<OpenApi>(undefined);
  const editor = useRef<EditorView>(undefined);
  const checks = useRef(0);
  const [review, setReview] = useState<Review>();
  const [check, setCheck] = useState<Check>();
  const [hint, setHint] = useState<string>();
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let current = true;
    // Without the schema, the editor still reports YAML errors and the dry run checks the rest.
    edit.schema().then(
      (document) => {
        if (!current) return;
        schema.current = document as OpenApi;
        if (editor.current) forceLinting(editor.current);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [edit]);

  useEffect(() => {
    if (review) {
      const side = (name: string) => [
        EditorState.readOnly.of(true),
        EditorView.contentAttributes.of({ "aria-label": `${label}, ${name}`, "aria-readonly": "true", tabindex: "0" }),
        yamlEditor(defaultKeymap),
        diffTheme,
      ];
      const merge = new MergeView({
        parent: parent.current!,
        a: { doc: review.live, extensions: side("on the cluster") },
        b: { doc: review.edited, extensions: side("your version") },
        collapseUnchanged: {},
      });
      return () => merge.destroy();
    }
    const view = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: draft.current,
        extensions: [
          EditorView.contentAttributes.of({ "aria-label": label }),
          history(),
          yamlEditor([...historyKeymap, ...defaultKeymap]),
          linter((view) => problems(view.state.doc.toString(), schema.current).map((problem) => ({ ...problem, severity: "error" }))),
          lintGutter(),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) draft.current = update.state.doc.toString();
          }),
        ],
      }),
    });
    editor.current = view;
    view.focus();
    return () => {
      editor.current = undefined;
      view.destroy();
    };
  }, [text, label, review]);

  const toReview = () => {
    const found = problems(draft.current, schema.current);
    if (found.length > 0) return setHint(`Fix ${found.length} ${found.length === 1 ? "problem" : "problems"} first.`);
    if (draft.current === text) return setHint("Nothing changed yet.");
    const object = parse(draft.current);
    setHint(undefined);
    if (edit.secret) {
      const live = parse(text);
      const changed = changedKeys(live, (object ?? {}) as SecretObject);
      setReview({ text: draft.current, object, live: maskedSecret(live, changed), edited: maskedSecret(object, changed), changed: [...changed].sort() });
    } else setReview({ text: draft.current, object, live: text, edited: draft.current, changed: [] });
    setCheck({ state: "running" });
    // A dry run still answering for an earlier review must not report on this one.
    const id = ++checks.current;
    edit.save(object, true).then(
      () => id === checks.current && setCheck({ state: "passed" }),
      (refusal: Refusal) => id === checks.current && setCheck({ state: "refused", refusal }),
    );
  };

  const apply = () => {
    setApplying(true);
    edit.save(review!.object, false).then(onClose, (refusal: Refusal) => {
      setApplying(false);
      if (refusal.kind !== "cancelled") setCheck({ state: "refused", refusal });
    });
  };

  const backToEdit = () => {
    checks.current++;
    setReview(undefined);
    setCheck(undefined);
  };

  return (
    <div className="yaml">
      <div className="yaml-bar">
        {review ? (
          <>
            <Button size="sm" variant="ghost" onClick={backToEdit}>
              Back to edit
            </Button>
            <Button size="sm" variant="primary" disabled={check?.state !== "passed"} loading={applying} onClick={apply}>
              {edit.guard ? "Apply anyway..." : "Apply"}
            </Button>
            <Outcome check={check} onReload={edit.reload} />
          </>
        ) : (
          <>
            <Button size="sm" variant="primary" onClick={toReview}>
              Review changes
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <span className="faint" role="status">
              {hint}
            </span>
          </>
        )}
      </div>
      {edit.guard}
      {review && edit.secret && review.changed.length > 0 && <ChangedValues keys={review.changed} live={parse(text)} edited={(review.object ?? {}) as SecretObject} access={edit.secret} />}
      {review && (
        <div className="yaml-sides" aria-hidden="true">
          <span>On the cluster</span>
          <span>Your version</span>
        </div>
      )}
      <div className="yaml-editor" ref={parent} />
    </div>
  );
}

function Outcome({ check, onReload }: { check?: Check; onReload: () => void }) {
  if (check?.state !== "refused")
    return (
      <span className="faint" role="status">
        {check?.state === "passed" ? "Server dry run passed." : "Server dry run..."}
      </span>
    );
  const { kind, message } = check.refusal;
  return kind === "conflict" ? (
    <span className="yaml-refused" role="alert">
      Changed on the cluster since you opened it, so nothing was applied.{" "}
      <Button size="sm" onClick={onReload}>
        Reload
      </Button>
    </span>
  ) : (
    <span className="yaml-refused" role="alert">
      {message}
    </span>
  );
}

/** The keys an edit of a Secret changes, each revealing on request the value on the cluster and the edited one. */
function ChangedValues({ keys, live, edited, access }: { keys: string[]; live: SecretObject; edited: SecretObject; access: SecretAccess }) {
  const { values, show, hide } = useRevealed();
  const [error, setError] = useState<string>();
  const reasonId = useId();
  const reveal = (key: string) => {
    const now = editedValue(edited, key) ?? "(removed)";
    if (!(key in (live.data ?? {}))) return show(key, `(new) -> ${now}`);
    access.reveal(key).then(
      (before) => show(key, `${before} -> ${now}`),
      (reason: { message: string }) => setError(reason.message),
    );
  };
  return (
    <div className="yaml-changed" aria-label="Changed values">
      {keys.map((key) => (
        <div key={key} className="yaml-changed-key">
          <b>{key}</b> <span className="faint">value changed</span>{" "}
          {values[key] !== undefined && <code>{values[key]}</code>}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`${values[key] !== undefined ? "Hide" : "Reveal"} ${key}`}
            disabled={access.denied !== null}
            aria-describedby={access.denied ? reasonId : undefined}
            onClick={() => (values[key] !== undefined ? hide(key) : reveal(key))}
          >
            {values[key] !== undefined ? "Hide" : "Reveal this key"}
          </Button>
        </div>
      ))}
      {error && (
        <span className="yaml-refused" role="alert">
          {error}
        </span>
      )}
      {access.denied && <AccessDenied denial={access.denied} reasonId={reasonId} />}
    </div>
  );
}
