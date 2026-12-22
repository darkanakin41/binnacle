/**
 * Calls `run` now, then again `ms` after each call ends, until the returned function stops it. Nothing runs while the
 * window is hidden; a call runs at once when it is shown again. `first` tells the first call from the ones after.
 */
export function poll(run: (first: boolean) => Promise<unknown>, ms: number): () => void {
  let first = true;
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const next = async () => {
    clearTimeout(timer);
    if (running || stopped || document.hidden) return;
    running = true;
    try {
      await run(first);
    } catch {
      // Each caller shows its own failures; the next call still comes.
    }
    first = false;
    running = false;
    if (!stopped) timer = setTimeout(next, ms);
  };

  document.addEventListener("visibilitychange", next);
  void next();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", next);
  };
}
