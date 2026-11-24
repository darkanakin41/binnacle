import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { sameForward, type AllClusterSettings, type SavedForward } from "./clusters";
import { PortForwardList, type RunningForward } from "./components/organisms/PortForwardList/PortForwardList";

export const FORWARDS_VIEW = "forwards";

/** The forwards each changed context saves to restore on launch. */
export type SavedForwards = Record<string, SavedForward[]>;

type Props = {
  settings: AllClusterSettings;
  /** Lists the forwards of this context only. */
  context?: string;
  title?: string;
  onSaved: (changes: SavedForwards) => void;
  onNew?: () => void;
};

const savedForm = ({ namespace, kind, name, port, localPort }: SavedForward): SavedForward => ({ namespace, kind, name, port, localPort });

/** The forwards of every cluster, or of one, which run until stopped or the app quits. */
export function PortForwards({ settings, context, title, onSaved, onNew }: Props) {
  const [forwards, setForwards] = useState<RunningForward[]>();
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(Date.now);
  const refresh = useCallback(
    () =>
      invoke<RunningForward[]>("list_forwards").then((all) => {
        setForwards(context ? all.filter((forward) => forward.context === context) : all);
        setNow(Date.now());
      }, (reason) => setError(String(reason))),
    [context],
  );

  useEffect(() => {
    refresh();
    // shortcut: polled while the view is open, for the pod each forward goes through; push it on a Channel if it lags.
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  const savedOf = (of: string) => settings[of]?.forwards ?? [];

  // Stopping a forward stops restoring it on launch.
  const stop = (stopped: RunningForward[]) =>
    Promise.all(stopped.map(({ id }) => invoke("stop_forward", { id }))).then(() => {
      const changes: SavedForwards = {};
      for (const forward of stopped) {
        const kept = (changes[forward.context] ?? savedOf(forward.context)).filter((saved) => !sameForward(saved, forward));
        if (kept.length < savedOf(forward.context).length) changes[forward.context] = kept;
      }
      if (Object.keys(changes).length > 0) onSaved(changes);
      refresh();
    });

  const restore = (forward: RunningForward, on: boolean) => {
    const others = savedOf(forward.context).filter((saved) => !sameForward(saved, forward));
    onSaved({ [forward.context]: on ? [...others, savedForm(forward)] : others });
  };

  return <PortForwardList forwards={forwards} error={error} settings={settings} title={title} now={now} onStop={stop} onRestore={restore} onNew={onNew} />;
}
