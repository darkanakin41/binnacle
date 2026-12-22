import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { reviewAccess } from "./access";
import type { ConnectError } from "./App";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import type { Resource } from "./Palette";
import { confirmation } from "./safety";
import type { Status } from "./theme/status";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { StatusIcon } from "./components/atoms/StatusIcon/StatusIcon";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import "./BulkRestart.css";

type Props = {
  /** The workloads to restart, of one kind on one cluster. */
  targets: Resource[];
  settings?: ClusterSettings;
  /** The targets that were restarted, by their place in `targets`. */
  onClose: (restarted: number[]) => void;
};

/** Absent while the target waits for its turn. */
type Outcome = { state: "denied" | "running" | "restarted" | "failed"; text: string };

const ICONS: Record<Outcome["state"], Status> = { denied: "unk", running: "pend", restarted: "ok", failed: "fail" };

/** Restarts several workloads one after the other: one dialog lists them all, asks once, and says how each went. */
export function BulkRestart({ targets, settings, onClose }: Props) {
  const { context, kind } = targets[0];
  const [outcomes, setOutcomes] = useState<(Outcome | undefined)[]>([]);
  const [running, setRunning] = useState(false);
  const stopped = useRef(false);
  const cluster = displayName(context, settings);
  const environment = environmentOf(context, settings);
  // Several workloads have no one name to type, so the cluster stands for them.
  const check = confirmation("restart", targets.length > 1 ? "cluster" : "object", environment, settings?.safety);
  const settle = (at: number, outcome: Outcome) => setOutcomes((all) => targets.map((_, i) => (i === at ? outcome : all[i])));

  useEffect(() => {
    let current = true;
    targets.forEach((target, i) =>
      reviewAccess("patch", target).then((denied) => {
        if (current && denied) settle(i, { state: "denied", text: denied.reason });
      }),
    );
    return () => {
      current = false;
      stopped.current = true;
    };
  }, []);

  const count = (state: Outcome["state"]) => outcomes.filter((outcome) => outcome?.state === state).length;
  const left = targets.map((_, i) => i).filter((i) => !["denied", "restarted"].includes(outcomes[i]?.state ?? ""));
  const [restarted, failed] = [count("restarted"), count("failed")];
  const plural = (n: number) => `${n} ${kind.toLowerCase()}${n === 1 ? "" : "s"}`;

  const run = async () => {
    stopped.current = false;
    setRunning(true);
    for (const at of left) {
      if (stopped.current) break;
      settle(at, { state: "running", text: "Restarting..." });
      const { group, namespace, name } = targets[at];
      await invoke<void>("restart_resource", { context, group, kind, namespace, name }).then(
        () => settle(at, { state: "restarted", text: "Restarted" }),
        (reason: ConnectError) => settle(at, { state: "failed", text: reason.message }),
      );
    }
    setRunning(false);
  };

  // Stops before the next target; what was asked for cannot be taken back.
  const cancel = () => {
    if (running) stopped.current = true;
    else onClose(targets.map((_, i) => i).filter((i) => outcomes[i]?.state === "restarted"));
  };

  const ran = running || restarted + failed > 0;
  return (
    check.allowed && (
      <ConfirmDialog
        open
        title={targets.length > 1 ? `Restart ${plural(targets.length)}?` : `Restart ${kind.toLowerCase()} ${targets[0].name}?`}
        where={
          <span>
            {kind}s on <b>{cluster}</b>
          </span>
        }
        env={TAGS[environment]}
        prod={environment === "production"}
        confirmLabel={left.length > 0 ? `${ran && failed === left.length ? "Retry" : "Restart"} ${plural(left.length)}` : undefined}
        cancelLabel={running ? "Stop" : ran ? "Close" : "Cancel"}
        typeToConfirm={left.length > 0 && check.type ? (check.type === "cluster" ? cluster : targets[0].name) : undefined}
        busy={running}
        onConfirm={run}
        onCancel={cancel}
      >
        The rollout of each one replaces its pods, one by one for a rolling update.
        <ul className="bulk" tabIndex={0} aria-label="Targets">
          {targets.map(({ namespace, name }, i) => {
            const outcome = outcomes[i];
            return (
              <li key={`${namespace}/${name}`}>
                {outcome ? <StatusIcon status={ICONS[outcome.state]} small /> : <span />}
                <span className="mono">
                  <span className="faint">{namespace}/</span>
                  {name}
                </span>
                {outcome && <span className={outcome.state === "failed" ? "bulk-failed" : "faint"}>{outcome.state === "denied" ? `Left out. ${outcome.text}` : outcome.text}</span>}
              </li>
            );
          })}
        </ul>
        <span role="status">{ran && [`${restarted} of ${targets.length} restarted`, failed > 0 && `${failed} failed`].filter(Boolean).join(", ")}</span>
      </ConfirmDialog>
    )
  );
}
