import { createContext, useContext, useEffect } from "react";

/** What a view asks of the pane that shows it; outside a workspace, nothing. */
export const PaneContext = createContext<{ setFullWidth: (full: boolean) => void }>({ setFullWidth: () => {} });

/** Gives the pane the whole workspace, over the other panes, until the caller unmounts. */
export function useFullWidth() {
  const { setFullWidth } = useContext(PaneContext);
  useEffect(() => {
    setFullWidth(true);
    return () => setFullWidth(false);
  }, [setFullWidth]);
}
