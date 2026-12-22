import { expect, test } from "vitest";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { editGuard, guessedOwner, type Confidence, type Owner, type Provenance } from "./provenance";

const secret: KubeObject = {
  apiVersion: "v1",
  kind: "Secret",
  metadata: {
    name: "db",
    namespace: "apps",
    ownerReferences: [{ apiVersion: "external-secrets.io/v1", kind: "ExternalSecret", name: "db", controller: true }],
    labels: { "helm.toolkit.fluxcd.io/name": "web", "helm.toolkit.fluxcd.io/namespace": "flux-system" },
  },
};
const owner = (kind: string, name: string, confidence: Confidence = "med"): Owner => ({ kind, name, confidence, source: "test" });
const provenance = (managedBy: Owner | null, deployedBy: Owner | null = null): Provenance => ({ managedBy, deployedBy, lastWrittenBy: null });

test("a controller wins over the deploying layer and links to its object", () => {
  const guard = editGuard(secret, provenance(owner("ExternalSecret", "db", "high"), owner("Argo CD", "web")), null);
  expect(guard).toEqual({
    headline: "This Secret is managed by ExternalSecret db",
    text: "ExternalSecret db reconciles it and overwrites this change at its next sync. Change the ExternalSecret to keep it.",
    deletion: "ExternalSecret db may create it again. To remove it for good, delete the ExternalSecret.",
    link: { label: "Edit the ExternalSecret instead", ref: { group: "external-secrets.io", kind: "ExternalSecret", namespace: "apps", name: "db" } },
  });
});

test("a controller a label names, without an owner reference, has no link", () => {
  const guard = editGuard({ ...secret, metadata: { name: "db" } }, provenance(owner("ExternalSecret", "")), null);
  expect(guard?.headline).toBe("This Secret is managed by ExternalSecret");
  expect(guard?.link).toBeUndefined();
});

test("low confidence on both layers warns of nothing", () => {
  expect(editGuard(secret, provenance(owner("ExternalSecret", "db", "low"), owner("Argo CD", "web", "low")), null)).toBeNull();
  expect(editGuard(secret, provenance(null), null)).toBeNull();
});

test("Argo CD says what its sync policy does, or what it may do when the Application is unreadable", () => {
  const argo = (automated: boolean, selfHeal: boolean) => editGuard(secret, provenance(null, owner("Argo CD", "web")), { namespace: "argocd", name: "web", automated, selfHeal, source: { repoUrl: "https://github.com/acme/ops", path: "web", revision: "" } });
  expect(argo(true, true)?.text).toBe("Self-heal is on, so Argo CD reverts this change at once. Change it in Git to keep it.");
  expect(argo(true, true)?.deletion).toBe("Self-heal is on, so Argo CD creates it again at once. To remove it for good, delete it in Git.");
  expect(argo(false, false)?.deletion).toBe("Auto-sync is off, so the next sync creates it again. To remove it for good, delete it in Git.");
  expect(argo(true, false)?.text).toMatch(/^Auto-sync is on without self-heal/);
  expect(argo(false, false)?.text).toMatch(/^Auto-sync is off/);
  expect(argo(true, true)?.link).toEqual({ label: "Open the Application instead", ref: { group: "argoproj.io", kind: "Application", namespace: "argocd", name: "web" } });
  expect(argo(true, true)?.git).toEqual({ host: "GitHub", url: "https://github.com/acme/ops/tree/HEAD/web" });

  const unknown = editGuard(secret, provenance(null, owner("Argo CD", "web")), null);
  expect(unknown?.headline).toBe("This Secret is deployed by Argo CD app web");
  expect(unknown?.text).toMatch(/^Argo CD may revert/);
  expect(unknown?.deletion).toMatch(/^Argo CD may create it again at once, if self-heal is on/);
  expect(unknown?.link).toBeUndefined();
});

test("Flux links to the HelmRelease its labels name; Helm and custom rules have no link", () => {
  const flux = editGuard(secret, provenance(null, owner("Flux HelmRelease", "web")), null);
  expect(flux?.link).toEqual({ label: "Edit the HelmRelease instead", ref: { group: "helm.toolkit.fluxcd.io", kind: "HelmRelease", namespace: "flux-system", name: "web" } });
  expect(editGuard(secret, provenance(null, owner("Helm", "grafana")), null)).toEqual({
    headline: "This Secret is deployed by Helm release grafana",
    text: "The next helm upgrade of the release overwrites this change. Change the chart values to keep it.",
    deletion: "The next helm upgrade of the release may create it again. To remove it for good, change the chart values.",
  });
  expect(editGuard(secret, provenance(null, owner("Helm", "")), null)?.headline).toBe("This Secret is deployed by Helm");
  expect(editGuard(secret, provenance(null, owner("Pulumi", "stack")), null)?.text).toBe("Pulumi stack may overwrite this change the next time it deploys the Secret.");
});

test("names the guess only when no layer is known with medium or high confidence", () => {
  const writer: Owner = { kind: "", name: "kustomize-controller", confidence: "low", source: "managedFields" };
  const helm: Owner = { kind: "Helm", name: "web", confidence: "med", source: "annotation meta.helm.sh/release-name" };
  expect(guessedOwner("ConfigMap", { managedBy: null, deployedBy: null, lastWrittenBy: writer })).toBe(writer);
  expect(guessedOwner("ConfigMap", { managedBy: null, deployedBy: helm, lastWrittenBy: writer })).toBeUndefined();
  const low = { ...helm, confidence: "low" as const };
  expect(guessedOwner("ConfigMap", { managedBy: null, deployedBy: low, lastWrittenBy: writer })).toBe(low);
  expect(guessedOwner("ConfigMap", { managedBy: null, deployedBy: null, lastWrittenBy: null })).toBeUndefined();
});

// Rust leaves kubectl and the cluster's own field managers out of lastWrittenBy: crates/binnacle-kube/src/provenance.rs.
test("guesses only where an unknown tool or a low-confidence rule names the owner", () => {
  const unknown: Owner = { kind: "", name: "e2e-operator", confidence: "low", source: "managedFields" };
  const guess = (kind: string, deployedBy: Owner | null, lastWrittenBy: Owner | null = null) => guessedOwner(kind, { managedBy: null, deployedBy, lastWrittenBy });
  expect(guess("ConfigMap", null), "kubectl-applied").toBeUndefined();
  expect(guess("Node", null, unknown), "Node").toBeUndefined();
  expect(guess("Event", null, unknown), "Event").toBeUndefined();
  expect(guess("ConfigMap", owner("Helm", "", "med"), unknown), "Helm label").toBeUndefined();
  expect(guess("ConfigMap", owner("Argo CD", "web", "med"), unknown), "Argo CD tracking").toBeUndefined();
  expect(guess("ConfigMap", null, unknown), "unknown manager").toBe(unknown);
  const instance = owner("Argo CD", "web", "low");
  expect(guess("ConfigMap", instance), "low-confidence rule").toBe(instance);
});
