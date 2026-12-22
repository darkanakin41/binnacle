import { useRef, useState } from "react";
import type { ConnectError } from "./App";
import type { AllClusterSettings } from "./clusters";
import { readOverview, type OverviewRead } from "./OverviewView";

/** What the last read of a cluster gave. `error` is why it failed, and `read` then holds the one before, if any. */
export type FleetRead = { reading?: boolean; read?: OverviewRead; at?: number; error?: string };

/** A cluster that accepts the connection and never answers would otherwise read forever. */
const ANSWER_MS = 30_000;

function answered<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject({ kind: "failed", message: `No answer within ${ANSWER_MS / 1000} s.` } satisfies ConnectError), ANSWER_MS);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

/**
 * The overviews of the connected clusters, kept while the app runs and read only when asked. Each cluster is read on its
 * own, so one that is slow or down holds back no other. `forget` drops what a cluster gave to another identity.
 */
export function useFleet(settings?: AllClusterSettings) {
  const [reads, setReads] = useState<Record<string, FleetRead>>({});
  const running = useRef(new Map<string, symbol>());

  const read = (context: string) => {
    if (running.current.has(context)) return;
    const run = Symbol();
    running.current.set(context, run);
    const end = (next: FleetRead) => {
      if (running.current.get(context) !== run) return;
      running.current.delete(context);
      setReads((all) => ({ ...all, [context]: { ...all[context], ...next, reading: false } }));
    };
    setReads((all) => ({ ...all, [context]: { ...all[context], reading: true } }));
    answered(readOverview(context, settings?.[context])).then(
      (read) => end({ read, at: Date.now(), error: undefined }),
      (reason: ConnectError) => end({ error: reason.message }),
    );
  };

  const forget = (context: string) => {
    running.current.delete(context);
    setReads(({ [context]: _, ...others }) => others);
  };

  return { reads, read, forget };
}
