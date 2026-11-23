import { useState } from "react";
import { Input } from "../../atoms/Input/Input";
import { usePicker } from "../../../keyboard/usePicker";

type Props = {
  /** Undefined for all namespaces. */
  namespace?: string;
  /** The namespaces the user may pick, already narrowed by the allow and deny lists. */
  namespaces: string[];
  /** Whether All namespaces is a choice: not when an allow list narrows them. */
  all: boolean;
  /** Why the namespaces could not be listed. */
  error?: string;
  onChange: (namespace?: string) => void;
  /** Called when the picker opens, to list the namespaces again. */
  onOpen?: () => void;
};

/** The namespace every list of the cluster shows. Type to filter; Enter picks the first match. Ctrl Shift N. */
export function NamespacePicker({ namespace, namespaces, all, error, onChange, onOpen }: Props) {
  const { chip, menu, place, close } = usePicker("n");
  const [filter, setFilter] = useState("");
  const shown = namespaces.filter((name) => name.includes(filter.trim()));

  const choose = (next?: string) => {
    onChange(next);
    setFilter("");
    close();
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="chip"
        popoverTarget="ctx-namespaces"
        aria-keyshortcuts="Control+Shift+N"
        onClick={() => {
          place();
          onOpen?.();
        }}
      >
        Namespace <b>{namespace ?? "All namespaces"}</b>
        <span className="faint" aria-hidden="true">
          Ctrl Shift N
        </span>
      </button>
      <div ref={menu} id="ctx-namespaces" className="menu ctx-list" popover="auto" role="dialog" aria-label="Choose a namespace">
        <form
          className="mrow"
          onSubmit={(e) => {
            e.preventDefault();
            if (shown[0]) choose(shown[0]);
          }}
        >
          <Input type="search" aria-label="Filter namespaces" placeholder={`Filter ${namespaces.length} namespaces`} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </form>
        {all && !filter && (
          <button type="button" className="mi" aria-current={namespace === undefined} onClick={() => choose(undefined)}>
            <span className="t">All namespaces</span>
          </button>
        )}
        {shown.map((name) => (
          <button key={name} type="button" className="mi" aria-current={name === namespace} onClick={() => choose(name)}>
            <span className="t">{name}</span>
          </button>
        ))}
        {error && (
          <p role="alert" className="mnote">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
