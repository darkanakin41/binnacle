// Follows the object of an open detail, see src-tauri/src/follow.rs.
import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { Resource } from "./Palette";
import { useShown } from "./components/organisms/Workspace/pane";

/** The resourceVersion the object is at now, its deletion, or that nothing more comes, such as when RBAC denies the watch. */
export type ObjectChange = { changed: string } | "deleted" | "unwatched";

/** An object that changes all the time is read again this often at most. */
const READ_EVERY_MS = 1000;
/** How often an unsettled object is read again beside its watch, for a health that times out without a change. */
const SETTLING_MS = 30_000;
const UNWATCHED_MS = 2000;

type Reads = {
  /** Follows the object at all; false once it is deleted. */
  active: boolean;
  /** A read is on its way. */
  reading: boolean;
  /** The resourceVersion the last read returned. */
  version?: string;
  /** The object is in a transition, such as a rollout: it is also read from time to time, and often when it cannot be watched. */
  settling: boolean;
  onRead: () => void;
  onDeleted: () => void;
};

/** Calls `onRead` when the object changed since the last read, while its view is shown. */
export function useLiveObject({ context, group, kind, namespace, name }: Resource, { active, reading, version, settling, onRead, onDeleted }: Reads) {
  const shown = useShown();
  const live = active && shown;
  const [changed, setChanged] = useState<string>();
  const [watched, setWatched] = useState(true);
  const readAt = useRef(0);

  useEffect(() => {
    if (reading) readAt.current = Date.now();
  }, [reading]);

  useEffect(() => {
    if (!live) return;
    let closed = false;
    let opened: number | undefined;
    const close = (watch: number) => invoke("unwatch_resource", { watch });
    const changes = new Channel<ObjectChange>();
    changes.onmessage = (change) => {
      if (closed) return;
      if (change === "deleted") onDeleted();
      else if (change === "unwatched") setWatched(false);
      else setChanged(change.changed);
    };
    setWatched(true);
    invoke<number>("watch_resource", { context, group, kind, namespace, name, changes }).then(
      (watch) => {
        if (closed) return close(watch);
        opened = watch;
      },
      () => !closed && setWatched(false),
    );
    return () => {
      closed = true;
      if (opened !== undefined) close(opened);
    };
  }, [context, group, kind, namespace, name, live]);

  // Each change asks for one read: the watch may still be behind the version a read returned.
  const stale = live && !reading && changed !== undefined && changed !== version;
  useEffect(() => {
    if (!stale) return;
    const timer = setTimeout(
      () => {
        setChanged(undefined);
        onRead();
      },
      Math.max(0, readAt.current + READ_EVERY_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [stale]);

  const waiting = live && settling && !reading;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(onRead, watched ? SETTLING_MS : UNWATCHED_MS);
    return () => clearTimeout(timer);
  }, [waiting, watched]);
}
