import { useId, useRef, useState } from "react";
import type { LogPod } from "../../../logs";
import { STATUS } from "../../../theme/status";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { Input } from "../../atoms/Input/Input";
import { Segmented } from "../Segmented/Segmented";
import "./PodPicker.css";

export type PickOrder = "newest" | "problems" | "hand";

type Props = {
  /** The pods of the selector, in the order the picker follows them. */
  pods: PodChoice[];
  /** The pods followed now. */
  followed: string[];
  /** The most pods followed at once. */
  max: number;
  order: PickOrder;
  onOrder: (order: PickOrder) => void;
  /** The pods picked by hand. */
  onPick: (pods: string[]) => void;
  /** Called when the picker opens, to list the pods again. */
  onOpen?: () => void;
};

export type PodChoice = Pick<LogPod, "name" | "node" | "status" | "problem">;

const ORDERS: { value: PickOrder; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "problems", label: "Problems first" },
  { value: "hand", label: "Pick by hand" },
];

// shortcut: the picker renders the first SHOWN pods that pass the filter; virtualize it when users pick among more.
const SHOWN = 200;

/** Which pods of a selector a log view follows: the newest, the unhealthy first, or a choice, up to `max`. */
export function PodPicker({ pods, followed, max, order, onOrder, onPick, onOpen }: Props) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const shown = pods.filter((pod) => pod.name.includes(filter)).slice(0, SHOWN);
  const full = followed.length >= max;

  const toggle = (name: string) => {
    onPick(followed.includes(name) ? followed.filter((other) => other !== name) : [...followed, name]);
  };

  return (
    <>
      <button
        type="button"
        className="capchip"
        popoverTarget={`${id}-pods`}
        onClick={(e) => {
          const { bottom, left } = e.currentTarget.getBoundingClientRect();
          menu.current?.style.setProperty("top", `${bottom + 4}px`);
          menu.current?.style.setProperty("left", `${left}px`);
          onOpen?.();
        }}
      >
        Following <b>{followed.length}</b> of {pods.length} pods <span className="faint">change</span>
      </button>
      <div ref={menu} id={`${id}-pods`} className="picker" popover="auto" role="dialog" aria-label="Choose pods to follow">
        <div className="picker-head">Follow up to {max} pods at once</div>
        <div className="picker-row">
          <Segmented label="Order" options={ORDERS} value={order} onChange={onOrder} />
        </div>
        <div className="picker-row">
          <Input type="search" aria-label="Filter pods" placeholder={`Filter ${pods.length} pods`} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <ul className="picker-pods">
          {shown.map((pod) => {
            const on = followed.includes(pod.name);
            return (
              <li key={pod.name}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && full}
                    onChange={() => {
                      if (order !== "hand") onOrder("hand");
                      toggle(pod.name);
                    }}
                  />
                  <StatusIcon status={pod.status} small label={STATUS[pod.status].label} />
                  <span className="mono">{pod.name}</span>
                  <span className="faint">{pod.node}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <p className="picker-note">Each pod is one API connection. Raise the limit, up to 20, in Settings &gt; Clusters &gt; Logs.</p>
      </div>
    </>
  );
}
