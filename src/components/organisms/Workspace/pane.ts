import { createContext, useContext, useEffect } from "react";

/** What a view asks of the pane that shows it; outside a workspace, nothing. */
export const PaneContext = createContext<{ setFullWidth: (full: boolean) => void; setDeleted: (deleted: boolean) => void }>({ setFullWidth: () => {}, setDeleted: () => {} });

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
