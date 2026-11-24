import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { forceLinting, lintGutter, linter } from "@codemirror/lint";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { parse } from "yaml";
import { Button } from "../../atoms/Button/Button";
import { Kbd } from "../../atoms/Kbd/Kbd";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { AccessDenied } from "../../molecules/AccessDenied/AccessDenied";
import type { Denial } from "../../../access";
import { changedKeys, editedValue, maskedSecret, useRevealed, type SecretAccess, type SecretObject } from "../../../secrets";
import { yamlEditor } from "./editor";
import { diffSide } from "./YamlDiff";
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

/** The fields of the edited object its head names. */
export type Named = { kind?: string; metadata?: { name?: string; namespace?: string } };

type Props = { text: string; object: Named; label: string; edit: Edit; onClose: () => void };

/**
 * Edits the YAML `text` of an object with schema checks, then reviews it: the live and the edited version side by
 * side, and a server dry run. Apply is possible only once the dry run passed.
 * shortcut: the edit is lost when the view closes or the detail switches tab; keep drafts when users ask for it.
 */
export function YamlEdit({ text, object: named, label, edit, onClose }: Props) {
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
      const side = (name: string) => diffSide(`${label}, ${name}`);
      const merge = new MergeView({
        parent: parent.current!,
        a: { doc: review.live, extensions: side("on the cluster") },
        b: { doc: review.edited, extensions: side("your version") },
        collapseUnchanged: {},
      });
      // The editor that had the focus is gone; the diff takes it, so Ctrl Enter applies from the keyboard.
      if (document.activeElement === document.body) merge.b.focus();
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

  // Captured before CodeMirror, whose default keymap inserts a blank line on Ctrl Enter. The review applies only once
  // the dry run passed; the edit goes to the review, so a change is never applied unseen.
  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!review) toReview();
    else if (check?.state === "passed" && !applying) apply();
  };

  // CodeMirror takes Esc first when it has a use for it, such as closing its search panel, and then prevents it.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };

  const { kind, metadata } = named;
  return (
    <div className="yaml" onKeyDown={onKeyDown} onKeyDownCapture={onKeyDownCapture}>
      <div className="yaml-head">
        <span className="yaml-title">
          {metadata?.namespace && <span className="faint">{metadata.namespace} / </span>}
          {kind} {metadata?.name}
        </span>
        <Segmented
          label="Mode"
          value={review ? "review" : "edit"}
          onChange={(mode) => (mode === "review" ? toReview() : backToEdit())}
          options={[
            { value: "edit", label: "Edit" },
            { value: "review", label: "Review changes" },
          ]}
        />
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close <Kbd>Esc</Kbd>
        </Button>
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
      <div className="applybar">
        <div className="checks">
          {review ? (
            <>
              <Outcome check={check} onReload={edit.reload} />
              <span className="faint">Applies as an update, field manager binnacle</span>
            </>
          ) : (
            <span className="faint" role="status">
              {hint}
            </span>
          )}
        </div>
        <div className="right">
          {review ? (
            <>
              <Button variant="ghost" onClick={backToEdit}>
                Back to edit
              </Button>
              <Button variant={edit.guard ? "default" : "primary"} aria-keyshortcuts="Control+Enter" disabled={check?.state !== "passed"} loading={applying} onClick={apply}>
                {edit.guard ? "Apply anyway\u2026" : "Apply"} <Kbd>Ctrl</Kbd>
                <Kbd>Enter</Kbd>
              </Button>
            </>
          ) : (
            <Button aria-keyshortcuts="Control+Enter" onClick={toReview}>
              Review changes <Kbd>Ctrl</Kbd>
              <Kbd>Enter</Kbd>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Outcome({ check, onReload }: { check?: Check; onReload: () => void }) {
  if (check?.state !== "refused")
    return (
      <span className="check" role="status">
        <StatusIcon status={check?.state === "passed" ? "ok" : "pend"} small />
        {check?.state === "passed" ? "Server dry run passed" : "Server dry run..."}
      </span>
    );
  const { kind, message } = check.refusal;
  return kind === "conflict" ? (
    <span className="check yaml-refused" role="alert">
      <StatusIcon status="fail" small />
      Changed on the cluster since you opened it, so nothing was applied.{" "}
      <Button size="sm" onClick={onReload}>
        Reload
      </Button>
    </span>
  ) : (
    <span className="check yaml-refused" role="alert">
      <StatusIcon status="fail" small />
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
