import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { forceLinting, lintGutter, linter } from "@codemirror/lint";
import { Chunk, MergeView } from "@codemirror/merge";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { parse } from "yaml";
import { Button } from "../../atoms/Button/Button";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { Segmented } from "../../molecules/Segmented/Segmented";
import { DeniedActions } from "../../molecules/DeniedActions/DeniedActions";
import { ConfirmDialog } from "../../molecules/ConfirmDialog/ConfirmDialog";
import type { Denial } from "../../../access";
import type { Status } from "../../../theme/status";
import { changedKeys, editedValue, maskedSecret, useRevealed, type SecretAccess, type SecretObject } from "../../../secrets";
import { useFullWidth } from "../Workspace/pane";
import { yamlEditor } from "./editor";
import { effectOf } from "./effect";
import { diffSide } from "./YamlDiff";
import { mergePatch } from "./patch";
import { problems, schemaOf, type OpenApi } from "./schema";

/** How the YAML view reaches the cluster. Both functions reject with the reason the app or the API server gave. */
export type Edit = {
  /** The OpenAPI v3 document that holds the schema of the kind. */
  schema: () => Promise<unknown>;
  /**
   * Saves the edited object with server-side apply; a dry run only checks it, and `force` takes the fields other
   * managers own. "conflict" means it changed since the read, "fieldConflict" that it changes fields other managers
   * own, "cancelled" that the user declined the confirm of a managed object or of a force.
   */
  save: (object: unknown, dryRun: boolean, force: boolean) => Promise<void>;
  /** The fields the edited object changes that another field manager owns; a failure shows nothing. */
  foreignFields?: (object: unknown) => Promise<ForeignField[]>;
  /** Reads the live object again. */
  reload: () => void;
  /** RBAC denies the user an update: Edit shows disabled, with why. */
  denied?: Denial | null;
  /** For a Secret: the diff masks every value and reveals the live value of a changed key on request. */
  secret?: SecretAccess;
  /** Warns that what manages the object overwrites the change; Apply then asks for a confirm. */
  guard?: (copyPatch?: () => Promise<void>) => ReactNode;
};

/** `count` is the changed lines, or for a Secret the changed keys; `schema` whether the schema of the kind checked it. */
type Review = { text: string; object: unknown; live: string; edited: string; changed: string[]; count: number; schema: boolean };

export type ForeignField = { field: string; manager: string };

type Refusal = { kind: string; message: string; fields?: ForeignField[] };
type Check = { state: "running" | "passed" } | { state: "refused"; refusal: Refusal };

/** The fields of the edited object the heads name. */
export type Named = { apiVersion?: string; kind?: string; metadata?: { name?: string; namespace?: string; resourceVersion?: string } };

/**
 * `creating`: `text` is the start of a new object, which the review compares with nothing and Create makes. `proposed`:
 * the YAML the edit starts from in place of `text`, reviewed at once.
 */
type Props = { text: string; proposed?: string; object: Named; readAt: Date; label: string; edit: Edit; onClose: () => void; onApplied?: () => void; creating?: boolean };

/** The lines a diff changes, counting a replaced line once. */
export function changedLines(a: string, b: string): number {
  const [docA, docB] = [Text.of(a.split("\n")), Text.of(b.split("\n"))];
  const lines = (doc: Text, from: number, to: number, end: number) => (to > from ? doc.lineAt(end).number - doc.lineAt(from).number + 1 : 0);
  return Chunk.build(docA, docB).reduce((sum, c) => sum + Math.max(lines(docA, c.fromA, c.toA, c.endA), lines(docB, c.fromB, c.toB, c.endB)), 0);
}

type Row = { status: Status; label: string; text: ReactNode; /** The refused dry run, which takes a row of the strip. */ wide?: boolean };

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * Edits the YAML `text` of an object with schema checks, then reviews it: the live and the edited version side by
 * side, and a server dry run. Apply is possible only once the dry run passed. It takes the full width of the workspace.
 * shortcut: the edit is lost when the view closes or the detail switches tab; keep drafts when users ask for it.
 */
export function YamlEdit({ text, proposed, object: named, readAt, label, edit, onClose, onApplied = onClose, creating }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const start = proposed ?? text;
  const draft = useRef(start);
  const schema = useRef<OpenApi>(undefined);
  const editor = useRef<EditorView>(undefined);
  const checks = useRef(0);
  const [review, setReview] = useState<Review>();
  const [check, setCheck] = useState<Check>();
  const [hint, setHint] = useState<string>();
  const [applying, setApplying] = useState(false);
  const [force, setForce] = useState(false);
  const [foreign, setForeign] = useState<ForeignField[] | "failed">();
  const [discarding, setDiscarding] = useState(false);
  useFullWidth();

  // Once per edit: the schema is of the kind, and the parent may pass a new `edit` while the object changes.
  useEffect(() => {
    let current = true;
    // Without the schema, the editor still reports YAML errors and the dry run checks the rest.
    edit
      .schema()
      .then(
        (document) => {
          if (!current) return;
          schema.current = document as OpenApi;
          if (editor.current) forceLinting(editor.current);
        },
        () => {},
      )
      // Unless the user went to the review or changed the YAML while the schema loaded.
      .then(() => current && proposed !== undefined && checks.current === 0 && draft.current === start && toReview());
    return () => {
      current = false;
    };
  }, []);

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
    const checked = !!schemaOf(schema.current, named.apiVersion, named.kind);
    if (edit.secret) {
      const live = parse(text);
      const changed = changedKeys(live, (object ?? {}) as SecretObject);
      setReview({ text: draft.current, object, live: maskedSecret(live, changed), edited: maskedSecret(object, changed), changed: [...changed].sort(), count: changed.size, schema: checked });
    } else {
      const live = creating ? "" : text;
      setReview({ text: draft.current, object, live, edited: draft.current, changed: [], count: changedLines(live, draft.current), schema: checked });
    }
    setForce(false);
    const id = dryRun(object, false);
    edit.foreignFields?.(object).then(
      (fields) => id === checks.current && setForeign(fields),
      () => id === checks.current && setForeign("failed"),
    );
  };

  /** Runs the server dry run of `object` and returns its id. */
  const dryRun = (object: unknown, forced: boolean) => {
    setCheck({ state: "running" });
    // A dry run still answering for an earlier review must not report on this one.
    const id = ++checks.current;
    edit.save(object, true, forced).then(
      () => id === checks.current && setCheck({ state: "passed" }),
      (refusal: Refusal) => id === checks.current && setCheck({ state: "refused", refusal }),
    );
    return id;
  };

  const forceApply = () => {
    setForce(true);
    dryRun(review!.object, true);
  };

  const apply = () => {
    setApplying(true);
    edit.save(review!.object, false, force).then(onApplied, (refusal: Refusal) => {
      setApplying(false);
      if (refusal.kind !== "cancelled") setCheck({ state: "refused", refusal });
    });
  };

  // A Secret is left out: its patch would put the values on a clipboard nothing clears.
  const copyPatch = review && !edit.secret ? () => navigator.clipboard.writeText(JSON.stringify(mergePatch(parse(text), review.object), null, 2)) : undefined;

  const backToEdit = () => {
    checks.current++;
    setReview(undefined);
    setCheck(undefined);
    setForeign(undefined);
    setForce(false);
  };

  // Captured before CodeMirror, whose default keymap inserts a blank line on Ctrl Enter. The review applies only once
  // the dry run passed; the edit goes to the review, so a change is never applied unseen.
  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (discarding || event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!review) toReview();
    else if (check?.state === "passed" && !applying) apply();
  };

  // One key press must not lose an edit: a changed draft asks first.
  const close = () => (draft.current === start ? onClose() : setDiscarding(true));

  // CodeMirror takes Esc first when it has a use for it, such as closing its search panel, and then prevents it. The
  // discard dialog, rendered inside, handles its own Esc.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || discarding) return;
    event.preventDefault();
    close();
  };

  const { kind, metadata } = named;
  // A new object has no live version to conflict with, and closing would lose it.
  const reload = () => {
    edit.reload();
    if (!creating) onClose();
  };
  const checked: Row[] = review
    ? [
        review.schema
          ? { status: "ok", label: "Schema", text: `Valid ${named.apiVersion} ${kind}` }
          : { status: "unk", label: "Schema", text: `None for ${named.apiVersion} ${kind}, the dry run checks it` },
        {
          status: check?.state === "passed" ? "ok" : check?.state === "refused" ? "fail" : "pend",
          label: "Server dry run",
          text: <Outcome check={check} onReload={reload} onForce={forceApply} />,
          wide: check?.state === "refused",
        },
        ...(edit.foreignFields ? [ownerRow(foreign)] : []),
        { label: "Effect", ...(creating ? { status: "ok" as const, text: `Creates the ${kind}` } : effectOf(named, review.object)) },
      ]
    : [];
  return (
    // Focusable, so a click beside its controls keeps Esc and Ctrl Enter working.
    <div className="yaml" data-region="edit" tabIndex={-1} onKeyDown={onKeyDown} onKeyDownCapture={onKeyDownCapture}>
      <div className="yaml-head" data-keys>
        <Button size="sm" variant="ghost" aria-keyshortcuts="Escape" onClick={close}>
          Close
        </Button>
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
            {
              value: "review",
              label: (
                <>
                  Review changes {review && <span className="n">{review.count}</span>}
                </>
              ),
            },
          ]}
        />
      </div>
      {edit.guard?.(copyPatch)}
      {review && edit.secret && review.changed.length > 0 && <ChangedValues keys={review.changed} live={parse(text)} edited={(review.object ?? {}) as SecretObject} access={edit.secret} />}
      {review && (
        <div className="yaml-sides">
          <div className="codehead">
            <b>On the cluster</b>
            <span className="faint">{creating ? "nothing yet" : edit.secret ? "values masked" : `resourceVersion ${metadata?.resourceVersion} - read ${readAt.toLocaleTimeString("en-GB")}`}</span>
          </div>
          <div className="codehead">
            <b>Your version</b>
            <span className="faint">{plural(review.count, edit.secret ? "key" : "line")} changed</span>
          </div>
        </div>
      )}
      <div className="yaml-editor" ref={parent} />
      {review && (
        // Focusable, as a long refusal or many owners scroll.
        <div className="yaml-checks" role="group" aria-label="Checks" tabIndex={0}>
          {checked.map(({ status, label, text, wide }) => (
            <div key={label} className={wide ? "yaml-check wide" : "yaml-check"}>
              <b>
                <StatusIcon status={status} small />
                {label}
              </b>
              {text}
            </div>
          ))}
        </div>
      )}
      <div className="applybar" data-keys>
        {review ? (
          <span className="faint">{creating ? "Creates it, as field manager binnacle" : `Server-side apply${force ? ", forced" : ""}, as field manager binnacle`}</span>
        ) : (
          <span className="faint" role="status">
            {hint}
          </span>
        )}
        <div className="right">
          {review ? (
            <>
              <Button variant="ghost" onClick={backToEdit}>
                Back to edit
              </Button>
              <Button variant={edit.guard || force ? "default" : "primary"} aria-keyshortcuts="Control+Enter" disabled={check?.state !== "passed"} loading={applying} onClick={apply}>
                {creating ? "Create" : edit.guard || force ? "Apply anyway\u2026" : "Apply"}
              </Button>
            </>
          ) : (
            <Button aria-keyshortcuts="Control+Enter" onClick={toReview}>
              Review changes
            </Button>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={discarding}
        title={creating ? `Discard the new ${kind}?` : `Discard your changes to ${kind} ${metadata?.name}?`}
        where={
          <span>
            {kind} {metadata?.namespace && <>in <b>{metadata.namespace}</b></>}
          </span>
        }
        env=""
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        focusCancel
        onConfirm={onClose}
        onCancel={() => setDiscarding(false)}
      >
        {creating ? "The YAML is lost; nothing is created on the cluster." : "The edited YAML is lost; the object on the cluster stays as it is."}
      </ConfirmDialog>
    </div>
  );
}

/** Which other field managers own the changed fields: undefined while it is read. */
function ownerRow(foreign: ForeignField[] | "failed" | undefined): Row {
  const label = "Field owner";
  if (!foreign) return { status: "pend", label, text: "Reading the field managers..." };
  if (foreign === "failed") return { status: "unk", label, text: "Could not read the field managers" };
  if (foreign.length === 0) return { status: "ok", label, text: "No other manager owns the changed fields" };
  return {
    status: "pend",
    label,
    text: foreign.map(({ field, manager }) => (
      <span key={`${field} ${manager}`}>
        {manager} owns <code>{field}</code>
      </span>
    )),
  };
}

function Outcome({ check, onReload, onForce }: { check?: Check; onReload: () => void; onForce: () => void }) {
  if (check?.state !== "refused") return <span role="status">{check?.state === "passed" ? "Accepted by the API server" : "Asking the API server..."}</span>;
  const { kind, message, fields } = check.refusal;
  if (kind === "fieldConflict")
    return (
      <span className="yaml-refused" role="alert">
        {fields?.map(({ field, manager }) => (
          <span key={`${field} ${manager}`}>
            Field <code>{field}</code> belongs to {manager}.{" "}
          </span>
        ))}
        Nothing was applied.{" "}
        <Button size="sm" onClick={onForce}>
          Force apply
        </Button>
      </span>
    );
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
      {access.denied && <DeniedActions denied={[{ label: "Reveal", denial: access.denied, reasonId }]} />}
    </div>
  );
}
