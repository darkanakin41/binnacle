import { useEffect, useRef, useState } from "react";
import type { Resource } from "./Palette";
import { findDetail, headerActions, type HeaderAction } from "./detailActions";
import { resourceView } from "./ResourceView";
import { ContextMenu, type MenuItem } from "./components/molecules/ContextMenu/ContextMenu";

type Props = {
  /** The object the row opened, whose detail holds the actions. */
  resource: Resource;
  at: { x: number; y: number };
  onClose: (refocus: boolean) => void;
};

const same = (a: HeaderAction[], b: HeaderAction[]) =>
  a.length === b.length && a.every((action, i) => action.button === b[i].button && action.label === b[i].label && action.denied === b[i].denied);

/**
 * The menu of a list row: the buttons of the header of the detail the row opened, so it runs what they run, with their
 * confirmations, and is disabled where they are. The header fills in as the detail loads, and the menu follows it.
 */
export function RowMenu({ resource, at, onClose }: Props) {
  const { kind, namespace, name } = resource;
  const view = resourceView(resource);
  const [actions, setActions] = useState<HeaderAction[]>([]);
  const shown = useRef(actions);

  useEffect(() => {
    const read = () => {
      const detail = findDetail(view);
      const next = detail ? headerActions(detail) : [];
      if (same(next, shown.current)) return;
      shown.current = next;
      setActions(next);
    };
    read();
    // shortcut: watches the whole document while the menu is open; observe the detail alone if this shows in profiles.
    const observer = new MutationObserver(read);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["disabled", "aria-describedby"] });
    return () => observer.disconnect();
  }, [view]);

  const copy = (text: string) => navigator.clipboard.writeText(text).catch(() => {});
  const items: MenuItem[] = [
    { label: "Copy name", run: () => copy(name) },
    ...(namespace ? [{ label: "Copy namespace/name", run: () => copy(`${namespace}/${name}`) }] : []),
    ...actions.map((action, i) => ({
      label: action.label,
      denied: action.denied,
      danger: action.danger,
      before: i === 0 || (action.danger && i === actions.length - 1),
      run: () => {
        // As a click on the header button: a dialog it opens gives the focus back to it.
        action.button.focus();
        action.button.click();
      },
    })),
  ];
  return <ContextMenu label={`Actions of ${kind.toLowerCase()}/${name}`} at={at} items={items} onClose={onClose} />;
}
