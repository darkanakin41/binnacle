import { invoke } from "@tauri-apps/api/core";
import { Fragment, useEffect, useRef, useState } from "react";
import type { ConnectError } from "./App";
import { Failure } from "./components/molecules/Failure/Failure";
import type { Resource } from "./Palette";
import { Section } from "./components/organisms/ResourceDetail/Section";
import type { ArgoApplication } from "./provenance";

/** `namespace` is set only for an object outside the namespace of the path, such as an Argo CD Application. */
type Node = { group: string; kind: string; name: string; namespace?: string };

/** The kinds on the path a request takes, as crates/binnacle-kube/src/relations.rs follows it. */
const ON_PATH = new Set(["apps/Deployment", "apps/ReplicaSet", "/Pod", "/Service", "networking.k8s.io/Ingress", "traefik.io/IngressRoute", "cert-manager.io/Certificate"]);

export const onPath = (group: string, kind: string) => ON_PATH.has(`${group}/${kind}`);

/** The path of an object, read once asked: shared by its Overview chain and its Relations tab, so one detail lists once. */
export function useRelations({ context, group, kind, namespace, name }: Resource) {
  const [asked, setAsked] = useState(false);
  const [path, setPath] = useState<Node[][]>();
  const [error, setError] = useState<string>();
  const [reads, setReads] = useState(0);

  useEffect(() => {
    if (!asked) return;
    let current = true;
    setError(undefined);
    invoke<Node[][]>("resource_relations", { context, group, kind, namespace, name }).then(
      (read) => current && setPath(read),
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [asked, context, group, kind, namespace, name, reads]);

  return { asked, path, error, ask: () => setAsked(true), retry: () => setReads((count) => count + 1) };
}

type Props = {
  resource: Resource;
  relations: ReturnType<typeof useRelations>;
  onOpen: (resource: Resource) => void;
  /** The Argo CD Application that deployed the object, which heads the path. */
  app?: ArgoApplication | null;
  /** Shows the Relations tab, from the chain in the Overview; absent, this is that tab. */
  onGraph?: () => void;
};

/**
 * The objects a request goes through with this one, owners first, each opening its detail: in the Overview, read once
 * the chain scrolls into view or on a click, or as the Relations tab, read when it opens.
 */
export function Relations({ resource, relations, onOpen, app, onGraph }: Props) {
  const { context, kind, namespace, name } = resource;
  const { asked, path, error, ask, retry } = relations;
  const placeholder = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!onGraph) ask();
    const element = placeholder.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && ask());
    observer.observe(element);
    return () => observer.disconnect();
  }, [asked]);

  const steps = path && (app ? [[{ group: "argoproj.io", kind: "Application", name: app.name, namespace: app.namespace }], ...path] : path);
  const section = (
    <Section
      title="Relations"
      more={
        onGraph && (
          <button type="button" className="more" onClick={onGraph}>
            Graph
          </button>
        )
      }
    >
      {error ? (
        <Failure title="Cannot read the relations" error={error} onRetry={retry} />
      ) : !asked ? (
        <p ref={placeholder} className="faint">
          <button type="button" className="more" onClick={ask}>
            Show relations
          </button>
        </p>
      ) : !steps ? (
        <p className="faint">Reading the objects of {namespace}...</p>
      ) : (
        <div className="chain">
          {steps.map((step, i) => (
            <Fragment key={i}>
              {i > 0 && (
                <span className="arr" aria-hidden="true">
                  &rsaquo;
                </span>
              )}
              {step.map((node) =>
                node.kind === kind && node.name === name ? (
                  <span key={`${node.kind}/${node.name}`} className="link here" aria-current="true">
                    <span className="k">{node.kind}</span> {node.name}
                  </span>
                ) : (
                  <button key={`${node.kind}/${node.name}`} type="button" className="link" onClick={() => onOpen({ context, namespace, ...node })}>
                    <span className="k">{node.kind}</span> {node.name}
                  </button>
                ),
              )}
            </Fragment>
          ))}
        </div>
      )}
    </Section>
  );
  return onGraph ? (
    section
  ) : (
    <div className="dbody" tabIndex={0}>
      {section}
    </div>
  );
}
