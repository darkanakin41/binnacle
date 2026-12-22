import { invoke } from "@tauri-apps/api/core";
import { useId, useMemo, useRef, useState } from "react";
import { stringify } from "yaml";
import { useDenial } from "./access";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
import { Button } from "./components/atoms/Button/Button";
import { Input } from "./components/atoms/Input/Input";
import { ActionButton } from "./components/molecules/ActionButton/ActionButton";
import { DeniedActions } from "./components/molecules/DeniedActions/DeniedActions";
import { YamlEdit, type Edit, type Named } from "./components/organisms/YamlView/YamlEdit";

/** The kinds a name alone makes; the others start from YAML. */
const BY_NAME = ["/Namespace"];

type Where = { context: string; group: string; kind: string; namespace?: string };

/**
 * Create in the toolbar of the list of a kind: a name for a kind that needs no more, else `onYaml` with the start of
 * the YAML. Read-only mode hides it; RBAC disables it, with why.
 */
export function NewResource({ context, group, kind, namespace, readOnly, onYaml, onCreated }: Where & { readOnly?: boolean; onYaml: (object: Named) => void; onCreated: (resource: Resource) => void }) {
  const denied = useDenial(readOnly ? undefined : "create", { context, group, kind, namespace: namespace ?? "", name: "" });
  const reasonId = useId();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (readOnly || denied === undefined) return null;

  // A namespaced kind listed in all namespaces starts in default; the YAML shows it before anything is created.
  const template = () => invoke<Named>("resource_template", { context, group, kind, namespace: namespace ?? "default" });
  const start = () => (BY_NAME.includes(`${group}/${kind}`) ? setNaming(true) : template().then(onYaml, (reason: ConnectError) => setError(reason.message)));
  const create = () => {
    setBusy(true);
    setError(undefined);
    template()
      .then((object) => {
        const named = { ...object, metadata: { ...object.metadata, name } };
        return invoke<void>("create_resource", { context, group, kind, object: named, dryRun: false }).then(() => named);
      })
      .then(
        (named) => {
          setBusy(false);
          setNaming(false);
          setName("");
          onCreated({ context, group, kind, namespace: named.metadata?.namespace ?? "", name });
        },
        (reason: ConnectError) => {
          setBusy(false);
          setError(reason.message);
        },
      );
  };

  return (
    <>
      {naming ? (
        <form
          className="rlist-new"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            setNaming(false);
            setError(undefined);
          }}
        >
          <Input aria-label={`Name of the new ${kind}`} placeholder={`${kind} name`} value={name} autoFocus onChange={(e) => setName(e.target.value)} />
          <Button size="sm" variant="primary" type="submit" disabled={!name.trim()} loading={busy}>
            Create
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => template().then((object) => onYaml({ ...object, metadata: { ...object.metadata, name } }))}>
            Edit YAML
          </Button>
        </form>
      ) : (
        <ActionButton onClick={start} denied={denied} reasonId={reasonId}>
          <span>
            Create<span className="rlist-create-kind"> {kind}</span>
          </span>
        </ActionButton>
      )}
      {error && (
        <span className="rlist-error" role="alert">
          {error}
        </span>
      )}
      {denied && <DeniedActions denied={[{ label: `Create ${kind}`, denial: denied, reasonId }]} namespace={namespace} />}
    </>
  );
}

/** The YAML editor of a new object of the kind, in place of its list; Create opens the object it made. */
export function NewResourceYaml({ context, group, kind, object, onClose, onCreated }: Where & { object: Named; onClose: () => void; onCreated: (resource: Resource) => void }) {
  // The parent passes a new onCreated on each render; a new edit would load the schema again.
  const created = useRef(onCreated);
  created.current = onCreated;
  const edit = useMemo<Edit>(
    () => ({
      schema: () => invoke("resource_schema", { context, group, kind }),
      save: (object, dryRun) =>
        invoke<void>("create_resource", { context, group, kind, object, dryRun }).then(() => {
          const { metadata } = object as Named;
          if (!dryRun) created.current({ context, group, kind, namespace: metadata?.namespace ?? "", name: metadata?.name ?? "" });
        }),
      reload: () => {},
    }),
    [context, group, kind],
  );
  const text = useMemo(() => stringify(object, { lineWidth: 0 }), [object]);
  const readAt = useMemo(() => new Date(), []);
  return <YamlEdit creating text={text} object={object} readAt={readAt} label={`New ${kind} YAML`} edit={edit} onClose={onClose} />;
}
