import { createContext, useContext, useEffect, useState } from "react";

/** What a view asks of the pane that shows it; outside a workspace, nothing. */
export const PaneContext = createContext<{ setFullWidth: (full: boolean) => void; setDeleted: (deleted: boolean) => void; visible: boolean }>({
  setFullWidth: () => {},
  setDeleted: () => {},
  visible: true,
});

/** Whether the user can see the view: its tab is the one its pane shows, and the window is not hidden. */
export function useShown() {
  const { visible } = useContext(PaneContext);
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible && !hidden;
}

/** Gives the pane the whole workspace, over the other panes, until the caller unmounts. */
export function useFullWidth() {
  const { setFullWidth } = useContext(PaneContext);
  useEffect(() => {
    setFullWidth(true);
    return () => setFullWidth(false);
  }, [setFullWidth]);
}

/** Marks the tab of the view as the one of a deleted object while `deleted`. */
export function useDeleted(deleted: boolean) {
  const { setDeleted } = useContext(PaneContext);
  useEffect(() => {
    if (!deleted) return;
    setDeleted(true);
    return () => setDeleted(false);
  }, [setDeleted, deleted]);
}
