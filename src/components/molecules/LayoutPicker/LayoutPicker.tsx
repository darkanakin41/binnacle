import { useState } from "react";
import type { SerializedDockview } from "dockview-react";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { usePicker } from "../../../keyboard/usePicker";
import "./LayoutPicker.css";

/** `layout` is null until the layout first changes; it then opens the first view. */
export type NamedLayout = { name: string; layout: SerializedDockview | null };

type Props = {
  layouts: NamedLayout[];
  active: number;
  onSelect: (index: number) => void;
  onSaveAs: (name: string) => void;
  onReset: () => void;
};

type Cell = { type: "leaf" | "branch"; data: unknown; size?: number };

// A branch lays its children out across the orientation of its parent.
function Cells({ node, row }: { node: Cell; row: boolean }) {
  if (node.type === "leaf") return <i style={{ flex: node.size ?? 1 }} />;
  return (
    <span style={{ flex: node.size ?? 1, flexDirection: row ? "row" : "column" }}>
      {(node.data as Cell[]).map((child, i) => (
        <Cells key={i} node={child} row={!row} />
      ))}
    </span>
  );
}

/** A small preview of the panes of a layout. */
export function LayoutThumb({ layout }: { layout: SerializedDockview | null }) {
  const grid = layout?.grid;
  return (
    <span className="lthumb" aria-hidden="true">
      {grid ? <Cells node={grid.root as Cell} row={grid.orientation === "HORIZONTAL"} /> : <i />}
    </span>
  );
}

/** The saved layouts of a cluster: choose one to open it, save the current one under a name, or reset it. Ctrl Shift L. */
export function LayoutPicker({ layouts, active, onSelect, onSaveAs, onReset }: Props) {
  const { chip, menu, place, close } = usePicker("l");
  const [naming, setNaming] = useState(false);
  const current = layouts[active];

  return (
    <>
      <button ref={chip} type="button" className="chip" popoverTarget="ws-layouts" aria-keyshortcuts="Control+Shift+L" onClick={place}>
        <LayoutThumb layout={current.layout} />
        Layout <b>{current.name}</b>
        <span className="faint" aria-hidden="true">
          Ctrl Shift L
        </span>
      </button>
      <div ref={menu} id="ws-layouts" className="menu" popover="auto">
        {layouts.map(({ name, layout }, i) => (
          <button
            key={i}
            type="button"
            className="mi"
            aria-current={i === active}
            onClick={() => {
              onSelect(i);
              close();
            }}
          >
            <LayoutThumb layout={layout} />
            <span className="t">{name}</span>
            {i < 9 && <span className="faint">Alt {i + 1}</span>}
          </button>
        ))}
        <hr />
        {naming ? (
          <form
            className="mi"
            onSubmit={(e) => {
              e.preventDefault();
              const name = new FormData(e.currentTarget).get("name")?.toString().trim();
              if (!name) return;
              setNaming(false);
              onSaveAs(name);
              close();
            }}
          >
            <Input name="name" aria-label="Layout name" placeholder="Layout name" autoFocus />
            <Button size="sm" type="submit">
              Save
            </Button>
          </form>
        ) : (
          <button type="button" className="mi" onClick={() => setNaming(true)}>
            <span className="t">Save current layout as...</span>
          </button>
        )}
        <button
          type="button"
          className="mi"
          onClick={() => {
            onReset();
            close();
          }}
        >
          <span className="t">Reset to default</span>
        </button>
      </div>
    </>
  );
}
