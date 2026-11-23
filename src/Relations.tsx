import { invoke } from "@tauri-apps/api/core";
import { Fragment, useEffect, useState } from "react";
import type { ConnectError } from "./App";
import type { Resource } from "./Palette";
import { Section } from "./components/organisms/ResourceDetail/Section";

type Node = { group: string; kind: string; name: string };

/** The kinds on the path a request takes, as crates/binnacle-kube/src/relations.rs follows it. */
const ON_PATH = new Set(["apps/Deployment", "apps/ReplicaSet", "/Pod", "/Service", "networking.k8s.io/Ingress", "traefik.io/IngressRoute"]);

export const onPath = (group: string, kind: string) => ON_PATH.has(`${group}/${kind}`);

/** The Relations tab: the objects a request goes through with this one, owners first, each opening its detail. */
export function Relations({ resource, onOpen }: { resource: Resource; onOpen: (resource: Resource) => void }) {
  const { context, group, kind, namespace, name } = resource;
  const [path, setPath] = useState<Node[][]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    invoke<Node[][]>("resource_relations", { context, group, kind, namespace, name }).then(
      (read) => current && setPath(read),
      (reason: ConnectError) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [context, group, kind, namespace, name]);

  return (
    <div className="dbody" tabIndex={0}>
      <Section title="Relations">
        {error ? (
          <p className="detail-error" role="alert">
            {error}
          </p>
        ) : !path ? (
          <p className="faint">Reading the objects of {namespace}...</p>
        ) : (
          <div className="chain">
            {path.map((step, i) => (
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
    </div>
  );
}
