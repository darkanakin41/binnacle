import { invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useEffect, useState } from "react";
import { stringify } from "yaml";
import type { ConnectError } from "./App";
import { displayName, environmentOf, type ClusterSettings } from "./clusters";
import type { Resource } from "./Palette";
import { confirmation } from "./safety";
import { Button } from "./components/atoms/Button/Button";
import { TAGS } from "./components/atoms/EnvTag/EnvTag";
import { ConfirmDialog } from "./components/molecules/ConfirmDialog/ConfirmDialog";
import { Failure } from "./components/molecules/Failure/Failure";
import { Section } from "./components/organisms/ResourceDetail/Section";
import { age } from "./components/organisms/ResourceList/columns";

// The editor loads on the first diff, so it stays out of the start-up bundle.
const YamlDiff = lazy(() => import("./components/organisms/YamlView/YamlDiff").then(({ YamlDiff }) => ({ default: YamlDiff })));

/** A resource whose live state differs from Git, as crates/binnacle-kube/src/argocd.rs returns it. */
type Difference = { group: string; kind: string; namespace: string; name: string; desired: unknown; live: unknown };
/** A sync of the Application, as Argo CD keeps it in `status.history`. */
type Deployment = { id: number; revision?: string; deployedAt?: string; initiatedBy?: { username?: string; automated?: boolean } };

/** Reads `command` of the Argo CD API for the Application once: undefined while it reads, or the error. */
function useArgoCd<T>(command: string, { context, namespace, name }: Resource, reads = 0) {
  const [read, setRead] = useState<{ value?: T; error?: string }>({});
  useEffect(() => {
    let current = true;
    setRead({});
    invoke<T>(command, { context, namespace, name }).then(
      (value) => current && setRead({ value }),
      (reason: ConnectError) => current && setRead({ error: reason.message }),
    );
    return () => {
      current = false;
    };
  }, [command, context, namespace, name, reads]);
  return read;
}

const yaml = (state: unknown) => (state === null ? "" : stringify(state, { lineWidth: 0 }));

/** The Diff tab of an Application: each resource whose live state differs from Git, both side by side. */
export function ArgoDiff({ resource }: { resource: Resource }) {
  const [reads, setReads] = useState(0);
  const { value: differences, error } = useArgoCd<Difference[]>("argocd_diff", resource, reads);
  return (
    <div className="dbody" tabIndex={0}>
      {error ? (
        <Failure title="Cannot compare with Git" error={error} onRetry={() => setReads((count) => count + 1)} />
      ) : !differences ? (
        <p className="faint">Asking Argo CD...</p>
      ) : differences.length === 0 ? (
        <p className="faint">Every resource matches Git.</p>
      ) : (
        differences.map((difference) => {
          const title = `${difference.kind} ${difference.namespace ? `${difference.namespace}/` : ""}${difference.name}`;
          return (
            <Section key={`${difference.group}/${title}`} title={title}>
              <Suspense>
                <YamlDiff label={title} a={{ name: "On the cluster", text: yaml(difference.live) }} b={{ name: "In Git", text: yaml(difference.desired) }} />
              </Suspense>
            </Section>
          );
        })
      )}
    </div>
  );
}

/** The History tab of an Application: its syncs, newest first, each but the current one with a rollback. */
export function ArgoHistory({ resource, settings }: { resource: Resource; settings?: ClusterSettings }) {
  const { context, namespace, name } = resource;
  const [reads, setReads] = useState(0);
  const { value: history, error } = useArgoCd<Deployment[]>("argocd_history", resource, reads);
  const [rolling, setRolling] = useState<{ to: Deployment; busy?: boolean; error?: string }>();
  const [done, setDone] = useState<string>();
  const environment = environmentOf(context, settings);
  const cluster = displayName(context, settings);
  // A rollback syncs, so it confirms as an Argo CD sync does; the safety policy hides what it refuses.
  const check = confirmation("force-sync", "object", environment, settings?.safety);

  const rollback = () => {
    if (!rolling) return;
    setRolling({ ...rolling, busy: true });
    invoke<void>("argocd_rollback", { context, namespace, name, id: rolling.to.id }).then(
      () => {
        setRolling(undefined);
        setDone(`Rollback to ${rolling.to.revision} requested`);
        setReads((count) => count + 1);
      },
      (reason: ConnectError) => setRolling({ ...rolling, busy: false, error: reason.message }),
    );
  };

  return (
    <div className="dbody" tabIndex={0}>
      <Section title="History">
        {done && <p role="status">{done}</p>}
        {error ? (
          <Failure title="Cannot read the history" error={error} onRetry={() => setReads((count) => count + 1)} />
        ) : !history ? (
          <p className="faint">Asking Argo CD...</p>
        ) : history.length === 0 ? (
          <p className="faint">Argo CD has not synced it yet.</p>
        ) : (
          <ul className="children">
            {history.map((deployment, i) => (
              <li key={deployment.id}>
                <span className="mono">{deployment.revision}</span>
                <span className="faint">
                  {deployment.deployedAt && `${age(deployment.deployedAt)} ago`}
                  {deployment.initiatedBy?.automated ? ", automated" : deployment.initiatedBy?.username && `, by ${deployment.initiatedBy.username}`}
                </span>
                {i === 0 ? (
                  <span className="faint">Current</span>
                ) : (
                  check.allowed && (
                    <Button size="sm" onClick={() => setRolling({ to: deployment })}>
                      Roll back
                    </Button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {rolling && check.allowed && (
        <ConfirmDialog
          open
          title={`Roll back application ${name}?`}
          where={
            <span>
              Application in <b>{namespace}</b> on <b>{cluster}</b>
            </span>
          }
          env={TAGS[environment]}
          prod={environment === "production"}
          confirmLabel="Roll back application"
          typeToConfirm={check.type && name}
          busy={rolling.busy}
          error={rolling.error}
          onConfirm={rollback}
          onCancel={() => setRolling(undefined)}
        >
          Argo CD syncs {rolling.to.revision} again, as deployed {rolling.to.deployedAt && `${age(rolling.to.deployedAt)} ago`}. Argo CD projects and roles apply; Argo CD
          refuses it while automated sync is on.
        </ConfirmDialog>
      )}
    </div>
  );
}
