import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import type { ClusterSettings } from "./clusters";
import { LogView } from "./components/organisms/LogView/LogView";
import { PodPicker, type PickOrder } from "./components/molecules/PodPicker/PodPicker";
import { useShown } from "./components/organisms/Workspace/pane";
import { closeLogs, logMatch, logPods, logWindow, openLogs, saveLogs, type Level, type LogMatch, type LogPod, type LogWindow } from "./logs";

/** The logs of one pod, or of the pods a workload's label selector matches. */
export type LogTarget = {
  context: string;
  namespace: string;
  /** Such as `pod/web-1` or `deployment/web`. */
  label: string;
  containers: string[];
  pod?: string;
  selector?: string;
};

const PREFIX = "logs:";

/** The workspace view of the logs of several pods; JSON, as a label selector may hold slashes. */
export const logsView = (target: LogTarget) => PREFIX + JSON.stringify(target);

export function viewLogs(view: string): LogTarget | undefined {
  return view.startsWith(PREFIX) ? JSON.parse(view.slice(PREFIX.length)) : undefined;
}

type Shown = Required<LogWindow>;

/** How often a view that found no pod lists them again. */
const NO_POD_MS = 2000;
const EMPTY: Shown = { total: 0, rows: 0, width: 0, matches: 0, received: 0, offset: 0, row: 0, lines: [], streams: [] };

/** `container` is the one shown first, the first of `containers` by default. */
type Props = LogTarget & { container?: string; settings?: ClusterSettings["logs"] };

/** Follows the logs of the target on a log view in Rust; closing it stops the streams. */
export function PodLogs({ context, namespace, label, containers, container: first = containers[0], pod, selector, settings = {} }: Props) {
  // Rust follows 20 at most whatever the settings say.
  const max = Math.min(settings.maxStreams ?? 5, 20);
  const [container, setContainer] = useState(first);
  const [previous, setPrevious] = useState(settings.previous ?? false);
  const [timestamps, setTimestamps] = useState(settings.timestamps ?? true);
  const [search, setSearch] = useState("");
  const [following, setFollowing] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [level, setLevel] = useState<Level>("other");
  const [range, setRange] = useState({ row: 0, limit: 0, cols: 0, tail: 0 });
  // The match to show: an index Rust counts around past either end, -1 for the last. A new object asks again.
  const [want, setWant] = useState({ nth: -1 });
  const [found, setFound] = useState<LogMatch | null>(null);
  const [view, setView] = useState<number>();
  const [shown, setShown] = useState<Shown>(EMPTY);
  const [error, setError] = useState<string>();
  const [order, setOrder] = useState<PickOrder>("newest");
  const [candidates, setCandidates] = useState<LogPod[]>();
  const [picked, setPicked] = useState<string[]>([]);
  const [listing, setListing] = useState(0);
  const shownNow = useShown();

  // shortcut: the pods are listed when the view opens, the order changes or the picker opens, not watched, so a
  // rollout's new pods wait for the next listing; watch the selector when users follow rollouts.
  useEffect(() => {
    if (!selector) return;
    let current = true;
    logPods(context, namespace, selector, order === "problems" ? "problems" : "newest").then(
      (pods) => current && setCandidates(pods),
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, namespace, selector, order, listing]);

  // A Job just made has no pod yet, nor has a workload before it scales up.
  const waiting = shownNow && !!selector && order !== "hand" && candidates?.length === 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setListing((n) => n + 1), NO_POD_MS);
    return () => clearTimeout(timer);
  }, [waiting, candidates]);

  const followed = pod ? [pod] : order === "hand" ? picked : (candidates ?? []).slice(0, max).map(({ name }) => name);
  const followedKey = followed.join(" ");

  useEffect(() => {
    if (followed.length === 0) return;
    let closed = false;
    let opened: number | undefined;
    setShown(EMPTY);
    openLogs(context, namespace, followed, { container, previous, tail: settings.tail ?? 500, maxStreams: max }, (update) =>
      setShown((before) => ({ ...before, ...update })),
    ).then(
      (id) => {
        if (closed) return closeLogs(id);
        opened = id;
        setView(id);
      },
      (reason: ConnectError) => setError(reason.message),
    );
    return () => {
      closed = true;
      setView(undefined);
      if (opened !== undefined) closeLogs(opened);
    };
  }, [context, namespace, followedKey, container, previous, max, settings.tail]);

  // While following, Rust sends the last lines as they arrive: the row, which moves with them, must not ask again.
  const row = following ? null : range.row;
  const limit = following ? range.tail : range.limit;
  useEffect(() => {
    if (view === undefined || limit === 0) return;
    logWindow(view, row, limit, { level, search, cols: range.cols }).catch((reason) => setError(String(reason)));
  }, [view, row, limit, range.cols, level, search]);

  // Searching stops following at the match, so new lines do not move it.
  useEffect(() => {
    if (view === undefined || !search) {
      setFound(null);
      return;
    }
    let current = true;
    logMatch(view, { level, search, cols: range.cols }, want.nth).then(
      (match) => {
        if (!current) return;
        setFound(match);
        if (match) setFollowing(false);
      },
      (reason) => setError(String(reason)),
    );
    return () => {
      current = false;
    };
  }, [view, level, search, range.cols, want]);

  return (
    <LogView
      label={label}
      streams={shown.streams}
      lines={shown.lines}
      row={shown.row}
      rows={shown.rows}
      total={shown.total}
      width={shown.width}
      matches={shown.matches}
      match={found}
      onMatch={(step) => setWant({ nth: (found?.nth ?? -1) + step })}
      received={shown.received}
      loading={!error && view === undefined && candidates?.length !== 0}
      error={error}
      search={search}
      onSearch={(next) => {
        setSearch(next);
        setWant({ nth: -1 });
      }}
      following={following}
      onFollow={setFollowing}
      level={level}
      onLevel={(next) => {
        setLevel(next);
        setWant({ nth: -1 });
      }}
      wrap={wrap}
      onWrap={setWrap}
      timestamps={timestamps}
      onTimestamps={setTimestamps}
      previous={previous}
      onPrevious={setPrevious}
      containers={containers}
      container={container}
      onContainer={setContainer}
      onDownload={() => view !== undefined && saveLogs(view, { level, search, cols: 0 }, label.replace("/", "-")).catch((reason) => setError(String(reason)))}
      onRange={(row, limit, cols, tail) =>
        setRange((before) =>
          before.row === row && before.limit === limit && before.cols === cols && before.tail === tail ? before : { row, limit, cols, tail },
        )
      }
      picker={
        selector && (
          <PodPicker
            pods={candidates ?? []}
            followed={followed}
            max={max}
            order={order}
            onOrder={(next) => {
              if (next === "hand") setPicked(followed);
              setOrder(next);
            }}
            onPick={(pods) => setPicked(pods.slice(0, max))}
            onOpen={() => setListing((n) => n + 1)}
          />
        )
      }
    />
  );
}
