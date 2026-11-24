import { useEffect, useState } from "react";
import type { ConnectError } from "./App";
import type { ClusterSettings } from "./clusters";
import { LogView } from "./components/organisms/LogView/LogView";
import { PodPicker, type PickOrder } from "./components/molecules/PodPicker/PodPicker";
import { closeLogs, logPods, logWindow, openLogs, saveLogs, type LogLine, type LogPod, type StreamState } from "./logs";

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

type Shown = { total: number; width: number; offset: number; lines: LogLine[]; streams: StreamState[] };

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
  const [range, setRange] = useState({ offset: 0, limit: 0 });
  const [view, setView] = useState<number>();
  const [shown, setShown] = useState<Shown>({ total: 0, width: 0, offset: 0, lines: [], streams: [] });
  const [error, setError] = useState<string>();
  const [order, setOrder] = useState<PickOrder>("newest");
  const [candidates, setCandidates] = useState<LogPod[]>();
  const [picked, setPicked] = useState<string[]>([]);
  const [listing, setListing] = useState(0);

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

  const followed = pod ? [pod] : order === "hand" ? picked : (candidates ?? []).slice(0, max).map(({ name }) => name);
  const followedKey = followed.join(" ");

  useEffect(() => {
    if (followed.length === 0) return;
    let closed = false;
    let opened: number | undefined;
    setShown({ total: 0, width: 0, offset: 0, lines: [], streams: [] });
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

  useEffect(() => {
    if (view === undefined || range.limit === 0) return;
    logWindow(view, following ? null : range.offset, range.limit, search).then(
      (window) => setShown((before) => ({ ...before, ...window })),
      (reason) => setError(String(reason)),
    );
  }, [view, range, following, search]);

  return (
    <LogView
      label={label}
      streams={shown.streams}
      lines={shown.lines}
      offset={shown.offset}
      total={shown.total}
      width={shown.width}
      loading={!error && view === undefined && candidates?.length !== 0}
      error={error}
      search={search}
      onSearch={setSearch}
      following={following}
      onFollow={setFollowing}
      timestamps={timestamps}
      onTimestamps={setTimestamps}
      previous={previous}
      onPrevious={setPrevious}
      containers={containers}
      container={container}
      onContainer={setContainer}
      onDownload={() => view !== undefined && saveLogs(view, search, label.replace("/", "-")).catch((reason) => setError(String(reason)))}
      onRange={(offset, limit) => setRange((before) => (before.offset === offset && before.limit === limit ? before : { offset, limit }))}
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
