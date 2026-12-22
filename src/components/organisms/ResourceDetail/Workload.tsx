import { Pill } from "../../atoms/Pill/Pill";
import { Children } from "./KindSections";
import type { Detail } from "./ResourceDetail";
import { Section } from "./Section";
import type { Condition, KubeObject, Ref } from "./summary";
import type { Status } from "../../../theme/status";

type Counts = {
  observedGeneration?: number;
  replicas?: number;
  readyReplicas?: number;
  updatedReplicas?: number;
  availableReplicas?: number;
  desiredNumberScheduled?: number;
  numberReady?: number;
  updatedNumberScheduled?: number;
  numberAvailable?: number;
  conditions?: Condition[];
};
export type Workload = { kind: string; metadata: { generation?: number }; spec: { replicas?: number; paused?: boolean }; status?: Counts };

/** Desired, ready, updated and available pods of a Deployment, StatefulSet, DaemonSet or ReplicaSet; a ReplicaSet has no updated count. */
export function replicas({ kind, spec, status = {} }: Workload): [string, number][] {
  if (kind === "DaemonSet") {
    return [
      ["Desired", status.desiredNumberScheduled ?? 0],
      ["Ready", status.numberReady ?? 0],
      ["Updated", status.updatedNumberScheduled ?? 0],
      ["Available", status.numberAvailable ?? 0],
    ];
  }
  const desired = spec.replicas ?? 1;
  return [
    ["Desired", desired],
    ["Ready", status.readyReplicas ?? 0],
    ...(kind === "ReplicaSet" ? [] : [["Updated", status.updatedReplicas ?? 0] as [string, number]]),
    ["Available", status.availableReplicas ?? 0],
  ];
}

/** How the rollout of a Deployment, StatefulSet or DaemonSet goes, from its counts and its Progressing condition. */
export function rollout(workload: Workload): { status: Status; label: string; text?: string } {
  const { metadata, spec, status = {} } = workload;
  const stuck = status.conditions?.find(({ type, reason }) => type === "Progressing" && reason === "ProgressDeadlineExceeded");
  if (stuck) return { status: "fail", label: "Stuck", text: stuck.message };
  if (spec.paused) return { status: "pend", label: "Paused" };
  if ((status.observedGeneration ?? 0) < (metadata.generation ?? 0)) return { status: "pend", label: "In progress", text: "The controller has not read the last change yet." };
  const [desired, , updated, available] = replicas(workload).map(([, count]) => count);
  if (updated < desired) return { status: "pend", label: "In progress", text: `${updated} of ${desired} updated.` };
  if (available < desired) return { status: "pend", label: "In progress", text: `${available} of ${desired} available.` };
  // A Deployment counts its old pods in `replicas` until they are gone.
  const old = workload.kind === "Deployment" ? (status.replicas ?? 0) - updated : 0;
  if (old > 0) return { status: "pend", label: "In progress", text: `${old} old pod${old === 1 ? "" : "s"} to remove.` };
  return { status: "ok", label: "Complete" };
}

/** The pods a rollout wants and the ones that run the new revision: a pod that is not available counts as a new one. */
export function rolledOut(workload: Workload): { value: number; max: number } {
  const { kind, status = {} } = workload;
  const [desired, , updated, available] = replicas(workload).map(([, count]) => count);
  const total = kind === "DaemonSet" ? desired : (status.replicas ?? 0);
  return { value: Math.max(0, Math.min(desired, updated - Math.max(0, total - available))), max: desired };
}

/** The replicas of a workload, how its rollout goes, and the pods its selector matches, each opening its detail. */
export function WorkloadSections({ object, detail, onOpen }: { object: KubeObject; detail: Detail; onOpen: (ref: Ref) => void }) {
  const workload = object as unknown as Workload;
  const counted = workload.kind !== "ReplicaSet" && rollout(workload);
  // The counts alone do not tell a rollout from pods that stay down; the health does, from when they last changed.
  const state = counted && counted.label === "In progress" && detail.health.problem ? { ...counted, status: detail.health.status, label: "Stalled" } : counted;
  return (
    <>
      <Section title="Replicas">
        <dl className="stats">
          {replicas(workload).map(([term, value]) => (
            <div key={term} className="stat">
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      {state && (
        <Section title="Rollout">
          <p className="chain">
            <Pill status={state.status}>{state.label}</Pill>
            {state.text}
          </p>
        </Section>
      )}
      <Section title="Pods">
        <Children kind="Pod" group="" items={detail.children} onOpen={onOpen} />
      </Section>
    </>
  );
}
