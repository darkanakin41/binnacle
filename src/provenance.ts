// What controls an object, evaluated in Rust: crates/binnacle-kube/src/provenance.rs.
import type { Provenance as Row } from "./components/molecules/ManagedBy/ManagedBy";
import { gitFolder, type GitFolder, type GitSource } from "./gitFolder";
import { related, type KubeObject, type Ref } from "./components/organisms/ResourceDetail/summary";

export type Confidence = "high" | "med" | "low";

/** `name` is empty when the rule names no object; `kind` is empty for a field manager. */
export type Owner = { kind: string; name: string; confidence: Confidence; source: string };

/**
 * A label or annotation that names what manages (`managed`) or deployed (`deployed`) an object. Without `value`, any
 * value matches and names the owner. Custom rules leave out `confidence`, which is then medium.
 */
export type Rule = { layer: "managed" | "deployed"; field: "label" | "annotation"; key: string; value?: string; shows: string; confidence?: Confidence };

/** `lastWrittenBy` is the last field manager, a guess the lists leave out. */
export type Provenance = { managedBy: Owner | null; deployedBy: Owner | null; lastWrittenBy: Owner | null };

const row = (term: string, { kind, name, confidence, source }: Owner, plain: boolean): Row => ({
  term,
  chain: [{ kind, name }],
  confidence,
  source,
  plain,
});

/**
 * The rows of the ManagedBy block: Managed by always, Deployed by when found, and the last writer only when neither
 * layer is known. Only a controller owner reference links to an object.
 */
export function provenanceRows({ managedBy, deployedBy, lastWrittenBy }: Provenance): Row[] {
  const rows = [managedBy ? row("Managed by", managedBy, managedBy.confidence !== "high") : { term: "Managed by", chain: [], confidence: "high" as const, source: "no ownerReference" }];
  if (deployedBy) rows.push(row("Deployed by", deployedBy, true));
  else if (!managedBy && lastWrittenBy) rows.push(row("Last written by", lastWrittenBy, true));
  return rows;
}

/**
 * The owner a low-confidence guess names when no layer is known with medium or high confidence; undefined otherwise,
 * and for a Node or an Event, which the cluster writes itself.
 */
export function guessedOwner(kind: string, { managedBy, deployedBy, lastWrittenBy }: Provenance): Owner | undefined {
  if (kind === "Node" || kind === "Event") return undefined;
  if ([managedBy, deployedBy].some((owner) => owner && owner.confidence !== "low")) return undefined;
  return managedBy ?? deployedBy ?? lastWrittenBy ?? undefined;
}

/** As `resource_detail` returns it: crates/binnacle-kube/src/detail.rs. */
export type ArgoApplication = { namespace: string; name: string; automated: boolean; selfHeal: boolean; source: GitSource | null };

/**
 * The warning before a change to an object that something else reconciles, and the object to change instead. `deletion`
 * replaces `text` before a delete, and `git` is the folder that holds the manifests.
 */
export type Guard = { headline: string; text: string; deletion: string; link?: { label: string; ref: Ref }; git?: GitFolder };

// Flux labels its objects with the name and the namespace of the HelmRelease or Kustomization that applied them.
const FLUX: Record<string, { group: string; kind: string }> = {
  "Flux HelmRelease": { group: "helm.toolkit.fluxcd.io", kind: "HelmRelease" },
  "Flux Kustomization": { group: "kustomize.toolkit.fluxcd.io", kind: "Kustomization" },
};

const named = ({ kind, name }: Owner) => (name ? `${kind} ${name}` : kind);

/**
 * The guard of an object whose controller, or else whose deploying layer, is known with high or medium confidence;
 * null otherwise. A low-confidence guess warns of nothing.
 * shortcut: links only to an owner reference, an Argo CD Application or a Flux object; link a Certificate or a Helm
 * release once their details exist.
 */
export function editGuard(
  object: KubeObject,
  { managedBy, deployedBy }: Provenance,
  argo: ArgoApplication | null,
): Guard | null {
  const what = `This ${object.kind}`;
  if (managedBy && managedBy.confidence !== "low") {
    const ref = related(object).find(({ kind, name }) => kind === managedBy.kind && name === managedBy.name);
    return {
      headline: `${what} is managed by ${named(managedBy)}`,
      text: `${named(managedBy)} reconciles it and overwrites this change at its next sync. Change the ${managedBy.kind} to keep it.`,
      deletion: `${named(managedBy)} may create it again. To remove it for good, delete the ${managedBy.kind}.`,
      link: ref && { label: `Edit the ${managedBy.kind} instead`, ref },
    };
  }
  if (!deployedBy || deployedBy.confidence === "low") return null;
  if (deployedBy.kind === "Argo CD") {
    const sync = (does: string, may: string, what: string) =>
      !argo
        ? `Argo CD may ${may} ${what} at once, if self-heal is on for the app.`
        : argo.selfHeal
          ? `Self-heal is on, so Argo CD ${does} ${what} at once.`
          : argo.automated
            ? `Auto-sync is on without self-heal, so Argo CD ${does} ${what} at the next commit.`
            : `Auto-sync is off, so the next sync ${does} ${what}.`;
    return {
      headline: `${what} is deployed by Argo CD app ${argo?.name ?? deployedBy.name}`,
      text: `${sync("reverts", "revert", "this change")} Change it in Git to keep it.`,
      deletion: `${sync("creates", "create", "it again")} To remove it for good, delete it in Git.`,
      link: argo ? { label: "Open the Application instead", ref: { group: "argoproj.io", kind: "Application", namespace: argo.namespace, name: argo.name } } : undefined,
      git: argo?.source ? gitFolder(argo.source) : undefined,
    };
  }
  const flux = FLUX[deployedBy.kind];
  if (flux) {
    const namespace = object.metadata.labels?.[`${flux.group}/namespace`];
    return {
      headline: `${what} is deployed by ${named(deployedBy)}`,
      text: "Flux reverts this change at its next reconcile. Change it in Git to keep it.",
      deletion: "Flux creates it again at its next reconcile. To remove it for good, delete it in Git.",
      link: namespace && deployedBy.name ? { label: `Edit the ${flux.kind} instead`, ref: { ...flux, namespace, name: deployedBy.name } } : undefined,
    };
  }
  if (deployedBy.kind === "Helm")
    return {
      headline: `${what} is deployed by Helm${deployedBy.name && ` release ${deployedBy.name}`}`,
      text: "The next helm upgrade of the release overwrites this change. Change the chart values to keep it.",
      deletion: "The next helm upgrade of the release may create it again. To remove it for good, change the chart values.",
    };
  return {
    headline: `${what} is deployed by ${named(deployedBy)}`,
    text: `${named(deployedBy)} may overwrite this change the next time it deploys the ${object.kind}.`,
    deletion: `${named(deployedBy)} may create it again the next time it deploys.`,
  };
}
