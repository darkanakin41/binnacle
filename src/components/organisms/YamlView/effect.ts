import type { Status } from "../../../theme/status";
import { mergePatch } from "./patch";

type Workload = {
  apiVersion?: string;
  kind?: string;
  spec?: {
    replicas?: number;
    paused?: boolean;
    template?: unknown;
    strategy?: { type?: string };
    updateStrategy?: { type?: string; rollingUpdate?: { partition?: number } };
  };
  status?: { desiredNumberScheduled?: number };
};

const ROLLS = ["apps/v1/Deployment", "apps/v1/StatefulSet", "apps/v1/DaemonSet"];

const pods = (count: number) => `${count} pod${count === 1 ? "" : "s"}`;

/** What the running pods of `live` go through once `edited` is applied: a workload replaces its pods when its template changes. */
export function effectOf(live: unknown, edited: unknown): { status: Status; text: string } {
  const [before, after] = [(live ?? {}) as Workload, (edited ?? {}) as Workload];
  if (!ROLLS.includes(`${before.apiVersion}/${before.kind}`)) return { status: "ok", text: `Updates the ${before.kind}` };
  const daemon = before.kind === "DaemonSet";
  const [from, to] = [before.spec?.replicas ?? 1, after.spec?.replicas ?? 1];
  const scales = !daemon && from !== to ? `Scales from ${from} to ${pods(to)}` : undefined;
  const templated = Object.keys(mergePatch(before.spec?.template ?? {}, after.spec?.template ?? {}) as object).length > 0;
  if (!templated) return scales ? { status: "pend", text: scales } : { status: "ok", text: "Restarts no pod" };
  const { paused, strategy, updateStrategy } = after.spec ?? {};
  // The pods a scale down removes are not replaced, and the ones a scale up adds are new.
  const kept = daemon ? (before.status?.desiredNumberScheduled ?? 0) : Math.min(from, to);
  const replaced = pods(Math.max(0, kept - (updateStrategy?.rollingUpdate?.partition ?? 0)));
  const rolls = paused
    ? "Replaces no pod while the rollout is paused"
    : updateStrategy?.type === "OnDelete"
      ? "Replaces a pod only once you delete it"
      : strategy?.type === "Recreate"
        ? `Stops ${pods(kept)} at once, then starts the new ones`
        : `Replaces ${replaced}, ${before.kind === "Deployment" ? "in a rolling update" : "one at a time"}`;
  return { status: "pend", text: scales ? `${scales}. ${rolls}` : rolls };
}
