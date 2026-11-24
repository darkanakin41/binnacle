import { Button } from "../../atoms/Button/Button";
import { Pill } from "../../atoms/Pill/Pill";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { relative } from "../ResourceList/columns";
import { Section } from "./Section";
import { POD } from "./summary";
import type { Status } from "../../../theme/status";

type Port = { containerPort: number; protocol?: string; name?: string };
type Container = { name: string; image?: string; ports?: Port[]; resources?: { requests?: Record<string, string>; limits?: Record<string, string> } };
type Terminated = { reason?: string; exitCode?: number; message?: string; finishedAt?: string };
type State = { waiting?: { reason?: string; message?: string }; running?: object; terminated?: Terminated };
export type ContainerStatus = { name: string; ready?: boolean; restartCount?: number; state?: State; lastState?: State };
export type Pod = {
  spec: { containers: Container[]; initContainers?: Container[] };
  status?: { containerStatuses?: ContainerStatus[]; initContainerStatuses?: ContainerStatus[] };
};

/** Opens the Logs tab on `container`, on the logs of its instance before the last restart when `previous`. */
export type OpenLogs = (container: string, previous: boolean) => void;

/** The state of a container as a pill shows it: why it waits or stopped, or whether it runs ready. */
export function containerState(status?: ContainerStatus): { status: Status; text: string } {
  const state = status?.state;
  if (state?.running) return status?.ready ? { status: "ok", text: "Running" } : { status: "pend", text: "Running, not ready" };
  if (state?.terminated) {
    const { reason, exitCode } = state.terminated;
    return { status: exitCode === 0 ? "ok" : "fail", text: `Terminated ${reason ?? `exit ${exitCode}`}` };
  }
  const reason = state?.waiting?.reason;
  return reason ? { status: POD[reason] ?? "fail", text: `Waiting ${reason}` } : { status: "pend", text: "Waiting" };
}

export type Cause = { container: string; title: string; text: string; status: Status; logs?: { previous: boolean } };

const PULL = ["ImagePullBackOff", "ErrImagePull", "InvalidImageName"];

/** Seconds of a Go duration such as `2m40s`, as the kubelet writes its back-off. */
const seconds = (duration: string) => [...duration.matchAll(/(\d+)([hms])/g)].reduce((sum, [, n, unit]) => sum + Number(n) * { h: 3600, m: 60, s: 1 }[unit]!, 0);

/**
 * Why the first failing container of a pod fails, init containers first: an image it cannot pull, a container it cannot
 * create, or the exit of its last run, with its restarts and, in a CrashLoopBackOff, when the kubelet tries again.
 * Undefined while every container runs, starts or completed.
 */
export function failureCause(pod: Pod, now = Date.now()): Cause | undefined {
  const containers = [...(pod.spec.initContainers ?? []), ...pod.spec.containers];
  const statuses = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
  for (const status of statuses) {
    const { state, lastState, restartCount = 0, name } = status;
    const waiting = state?.waiting?.reason;
    const crashed = state?.terminated?.exitCode ? state.terminated : undefined;
    // A container that restarts after a crash runs unready until it fails again; the crash is still the cause.
    const last = lastState?.terminated?.exitCode && (waiting || (state?.running && !status.ready)) ? lastState.terminated : undefined;
    const pending = waiting === undefined || POD[waiting] === "pend";
    if (!crashed && !last && pending) continue;
    const container = containers.find((c) => c.name === name);
    const exit = crashed ?? last;
    // The kubelet's message, such as `back-off 2m40s restarting failed container=...`, counts from the last exit.
    const backOff = waiting === "CrashLoopBackOff" && state?.waiting?.message?.match(/back-off (\S+) restarting/)?.[1];
    const retry = backOff && last?.finishedAt && Date.parse(last.finishedAt) + seconds(backOff) * 1000;
    const next = retry && retry > now ? `; the next try is ${relative(new Date(retry).toISOString(), now)}` : "";
    if (!exit) {
      const title = PULL.includes(waiting!) ? `Cannot pull the image (${waiting})` : `Cannot start the container (${waiting})`;
      return { container: name, title, text: [`Container ${name}${PULL.includes(waiting!) && container?.image ? ` uses ${container.image}.` : "."}`, state?.waiting?.message].filter(Boolean).join(" "), status: "fail" };
    }
    const limit = container?.resources?.limits?.memory;
    const title =
      exit.reason === "OOMKilled" ? `Killed for using too much memory (OOMKilled, exit ${exit.exitCode})` : `Exited with code ${exit.exitCode} (${exit.reason ?? "Error"})`;
    const memory = exit.reason !== "OOMKilled" ? "" : limit ? ` has a ${limit} memory limit. It` : " has no memory limit, so the node ran out of memory. It";
    return {
      container: name,
      title,
      text: [`Container ${name}${memory} restarted ${restartCount} time${restartCount === 1 ? "" : "s"}${next}.`, exit.message].filter(Boolean).join(" "),
      status: "fail",
      logs: { previous: !crashed },
    };
  }
  return undefined;
}

const resources = ({ requests = {}, limits = {} }: NonNullable<Container["resources"]>) =>
  [...new Set([...Object.keys(requests), ...Object.keys(limits)])].map((name) => `${name} ${requests[name] ?? "-"} / ${limits[name] ?? "-"}`).join("; ");

/** The failure cause above the containers of a pod, then each container with its state, restarts, image, ports and resources. */
export function PodSections({ pod, onLogs }: { pod: Pod; onLogs?: OpenLogs }) {
  const cause = failureCause(pod);
  const statusOf = (name: string, init: boolean) => (init ? pod.status?.initContainerStatuses : pod.status?.containerStatuses)?.find((status) => status.name === name);
  const all = [...(pod.spec.initContainers ?? []).map((container) => ({ container, init: true })), ...pod.spec.containers.map((container) => ({ container, init: false }))];
  return (
    <>
      {cause && (
        <section className={`callout ${cause.status}`} aria-label="Failure cause">
          <StatusIcon status={cause.status} />
          <div className="c-body">
            <strong>{cause.title}</strong>
            <p>{cause.text}</p>
            {cause.logs && onLogs && (
              <div className="acts">
                <Button size="sm" onClick={() => onLogs(cause.container, cause.logs!.previous)}>
                  Logs before the crash
                </Button>
              </div>
            )}
          </div>
        </section>
      )}
      <Section title="Containers">
        {all.map(({ container, init }) => {
          const status = statusOf(container.name, init);
          const state = containerState(status);
          const last = status?.lastState?.terminated;
          const rows: [string, string | undefined][] = [
            ["Ready", status ? (status.ready ? "Yes" : "No") : undefined],
            ["Restarts", status ? String(status.restartCount ?? 0) : undefined],
            ["Last exit", last && [last.reason, `exit ${last.exitCode}`, last.finishedAt && relative(last.finishedAt)].filter(Boolean).join(", ")],
            ["Image", container.image],
            ["Ports", container.ports?.map(({ containerPort, protocol = "TCP", name }) => `${containerPort}/${protocol}${name ? ` ${name}` : ""}`).join(", ")],
            ["Requests / limits", container.resources && (resources(container.resources) || undefined)],
          ];
          return (
            <dl key={`${init}/${container.name}`} className="kv ctr" aria-label={`Container ${container.name}`}>
              <div className="kv-row">
                <dt>
                  {container.name}
                  {init && <span className="faint"> init</span>}
                </dt>
                <dd>
                  <Pill status={state.status}>{state.text}</Pill>
                </dd>
              </div>
              {rows.map(
                ([term, value]) =>
                  value !== undefined && (
                    <div key={term} className="kv-row">
                      <dt>{term}</dt>
                      <dd className={term === "Image" ? "mono" : undefined} title={value}>
                        {value}
                      </dd>
                    </div>
                  ),
              )}
            </dl>
          );
        })}
      </Section>
    </>
  );
}
