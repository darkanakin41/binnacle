import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ReactNode } from "react";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
import { poll } from "./polling";
import { StatusIcon } from "./components/atoms/StatusIcon/StatusIcon";
import { Failure } from "./components/molecules/Failure/Failure";
import { Section } from "./components/organisms/ResourceDetail/Section";
import { age } from "./components/organisms/ResourceList/columns";
import { useShown } from "./components/organisms/Workspace/pane";
import "./ConfigOrigins.css";

/** As crates/binnacle-kube/src/origins.rs returns them; none of it holds a value. */
type Entry = {
  container: string;
  name: string;
  /** A key of `sources[source]`, null for all of them, or in words what else sets it. */
  origin: { source: number; key: string | null } | { text: string };
  fixed: boolean;
  missing: boolean;
  /** The pods that still have what the source held before, null when the cluster does not record it. */
  older: number | null;
};
type Source = { kind: "ConfigMap" | "Secret"; name: string; access: "read" | "missing" | "denied"; externalSecret: string | null; written: string | null; older: number };
export type Origins = { variables: Entry[]; files: Entry[]; sources: Source[]; pods: number | null };

/** The kinds whose detail has a Config tab: a pod, and what creates pods that keep running. */
const WITH_CONFIG = ["/Pod", "apps/Deployment", "apps/StatefulSet", "apps/DaemonSet"];
export const hasConfig = (group: string, kind: string) => WITH_CONFIG.includes(`${group}/${kind}`);

/** The sources have no watch of their own, so they are read again this often. */
const READ_EVERY_MS = 30_000;

type Props = {
  resource: Resource;
  /** The version of the object in the detail: another one reads again. */
  version?: string;
  onOpen: (resource: Resource) => void;
  /** The button that restarts the workload, when the user may. */
  restart?: ReactNode;
};

/** Where each environment variable and mounted file of the pod, or of the pods of the workload, comes from. */
export function ConfigOrigins({ resource, version, onOpen, restart }: Props) {
  const { context, group, kind, namespace, name } = resource;
  const [origins, setOrigins] = useState<Origins>();
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);
  const shown = useShown();

  useEffect(() => {
    if (!shown) return;
    let current = true;
    const stop = poll(
      () =>
        invoke<Origins>("config_origins", { context, kind, namespace, name }).then(
          (read) => {
            if (!current) return;
            setOrigins(read);
            setError(undefined);
          },
          (reason: ConnectError) => current && setError(reason.message),
        ),
      READ_EVERY_MS,
    );
    return () => {
      current = false;
      stop();
    };
  }, [context, group, kind, namespace, name, version, shown, reads]);

  const link = (group: string, kind: string, name: string) => (
    <button type="button" className="link" onClick={() => onOpen({ context, group, kind, namespace, name })}>
      <span className="k">{kind}</span> {name}
    </button>
  );
  const isPod = kind === "Pod";
  const stale = origins?.sources.filter((source) => source.older > 0) ?? [];

  return (
    <div className="dbody" tabIndex={0}>
      {error && <Failure title="Cannot read where the configuration comes from" error={error} note={origins && "Showing it as it was before."} onRetry={() => setReads((count) => count + 1)} />}
      {!origins && !error && (
        <p className="faint" role="status">
          Reading the ConfigMaps and Secrets of {name}...
        </p>
      )}
      {stale.length > 0 && (
        <section className="callout pend" aria-label="Older configuration">
          <StatusIcon status="pend" />
          <div className="c-body">
            {stale.map((source) => (
              <strong key={`${source.kind}/${source.name}`}>
                {isPod ? "This pod" : `${source.older} ${source.older === 1 ? "pod" : "pods"}`} started before {source.kind} {source.name} was last written
                {source.written && `, ${age(source.written)} ago`}.
              </strong>
            ))}
            <p>Environment variables and files mounted with a subPath keep what they were at the start, until a restart.</p>
            {restart && <div className="acts">{restart}</div>}
          </div>
        </section>
      )}
      {origins && (
        <>
          <Entries title="Environment variables" of="Name" none="The spec sets no environment variable." entries={origins.variables} origins={origins} isPod={isPod} link={link} />
          <Entries title="Mounted files" of="Path" none="No ConfigMap, Secret or projected volume is mounted." entries={origins.files} origins={origins} isPod={isPod} link={link} />
          <p className="faint config-note">Values stay hidden here. Variables that the image itself sets are not listed.</p>
        </>
      )}
    </div>
  );
}

type EntriesProps = {
  title: string;
  /** The heading of the first column. */
  of: string;
  none: string;
  entries: Entry[];
  origins: Origins;
  isPod: boolean;
  link: (group: string, kind: string, name: string) => ReactNode;
};

function Entries({ title, of, none, entries, origins, isPod, link }: EntriesProps) {
  const containers = new Set([...origins.variables, ...origins.files].map((entry) => entry.container)).size > 1;
  return (
    <Section title={title}>
      {entries.length === 0 ? (
        <p className="faint">{none}</p>
      ) : (
        <table className="config-table">
          <thead>
            <tr>
              <th scope="col">{of}</th>
              {containers && <th scope="col">Container</th>}
              <th scope="col">Where it comes from</th>
              <th scope="col">{isPod ? "In the running pod" : "In the running pods"}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry, at) => {
              const source = "source" in entry.origin ? origins.sources[entry.origin.source] : undefined;
              return (
                <tr key={at}>
                  <th scope="row">{entry.name}</th>
                  {containers && <td>{entry.container}</td>}
                  <td>
                    {"text" in entry.origin ? (
                      entry.origin.text
                    ) : (
                      <span className="chain">
                        {link("", source!.kind, source!.name)}{" "}
                        <span className="faint">{entry.origin.key === null ? "every key" : <>key <span className="mono">{entry.origin.key}</span></>}</span>{" "}
                        {source!.externalSecret && (
                          <>
                            <span className="faint">from</span> {link("external-secrets.io", "ExternalSecret", source!.externalSecret)}
                          </>
                        )}
                      </span>
                    )}
                  </td>
                  <td>{source && <State entry={entry} source={source} pods={origins.pods} isPod={isPod} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Section>
  );
}

/** Whether the running pods have what the source holds now; nothing when the cluster does not say. */
function State({ entry, source, pods, isPod }: { entry: Entry; source: Source; pods: number | null; isPod: boolean }) {
  const [status, text] = entry.missing
    ? (["unk", source.access === "missing" ? `No ${source.kind} of this name` : "No such key"] as const)
    : source.access === "denied"
      ? (["unk", `You may not read the ${source.kind}`] as const)
      : !entry.fixed
        ? (["ok", "Refreshes by itself"] as const)
        : entry.older === null
          ? []
          : entry.older === 0
            ? (["ok", "Current"] as const)
            : (["pend", `${isPod || entry.older === pods ? "Older" : `${entry.older} of ${pods} older`} than the ${source.kind}`] as const);
  return (
    status && (
      <span className={`config-state ${status}`}>
        <StatusIcon status={status} small /> {text}
      </span>
    )
  );
}
