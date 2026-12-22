import { expect, test } from "vitest";
import { actionCheck, deletedWith, externalSecretOf, objectActions } from "./actions";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";

const object = (spec?: KubeObject["spec"]): KubeObject => ({ apiVersion: "v1", kind: "X", metadata: { name: "x" }, spec });

test("each kind offers its actions, and every kind can be deleted", () => {
  expect(objectActions("apps", "Deployment", object())).toEqual(["scale", "restart", "delete"]);
  expect(objectActions("apps", "StatefulSet", object())).toEqual(["scale", "restart", "delete"]);
  expect(objectActions("apps", "ReplicaSet", object())).toEqual(["scale", "delete"]);
  expect(objectActions("apps", "DaemonSet", object())).toEqual(["restart", "delete"]);
  expect(objectActions("", "Node", object())).toEqual(["cordon", "drain", "delete"]);
  expect(objectActions("", "Node", object({ unschedulable: true }))).toEqual(["uncordon", "drain", "delete"]);
  expect(objectActions("", "ConfigMap", object())).toEqual(["delete"]);
  expect(objectActions("e2e.binnacle.dev", "Deployment", object())).toEqual(["delete"]);
  expect(objectActions("external-secrets.io", "ExternalSecret", object())).toEqual(["force-sync", "delete"]);
  expect(objectActions("batch", "CronJob", object())).toEqual(["run", "suspend", "delete"]);
  expect(objectActions("batch", "CronJob", object({ suspend: true }))).toEqual(["run", "resume", "delete"]);
  expect(objectActions("cert-manager.io", "Certificate", object())).toEqual(["renew", "delete"]);
  expect(objectActions("argoproj.io", "Application", object())).toEqual(["sync", "refresh", "delete"]);
});

test("Force sync refreshes an ExternalSecret, or the one that controls a Secret", () => {
  const owned = (kind: string, apiVersion = "external-secrets.io/v1"): KubeObject => ({
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "db", ownerReferences: [{ apiVersion, kind, name: "db-source", controller: true }] },
  });
  expect(externalSecretOf("external-secrets.io", "ExternalSecret", object())).toBe("x");
  expect(externalSecretOf("", "Secret", owned("ExternalSecret"))).toBe("db-source");
  expect(objectActions("", "Secret", owned("ExternalSecret"))).toEqual(["force-sync", "delete"]);
  expect(externalSecretOf("", "Secret", owned("Certificate", "cert-manager.io/v1"))).toBeUndefined();
  expect(externalSecretOf("", "Secret", object())).toBeUndefined();
});

test("each action follows the policy of its kind of risk", () => {
  expect(actionCheck("scale", "Deployment", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("scale", "Deployment", 3, "production")).toEqual({ allowed: true });
  expect(actionCheck("restart", "Deployment", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("cordon", "Node", 0, "development")).toEqual({ allowed: true, type: "cluster" });
  expect(actionCheck("drain", "Node", 0, "production")).toEqual({ allowed: true, type: "cluster" });
  expect(actionCheck("uncordon", "Node", 0, "production")).toEqual({ allowed: true });
  expect(actionCheck("delete", "Namespace", 0, "none")).toEqual({ allowed: true, type: "cluster" });
  expect(actionCheck("delete", "ConfigMap", 0, "none")).toEqual({ allowed: true });
  expect(actionCheck("force-sync", "ExternalSecret", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("force-sync", "ExternalSecret", 0, "development", { checks: { "force-sync": "type" } })).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("renew", "Certificate", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("renew", "Certificate", 0, "none", { checks: { "force-sync": "type" } })).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("sync", "Application", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("sync", "Application", 0, "none", { checks: { "force-sync": "type" } })).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("refresh", "Application", 0, "production")).toEqual({ allowed: true });
  expect(actionCheck("run", "CronJob", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("suspend", "CronJob", 0, "production")).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("resume", "CronJob", 0, "production")).toEqual({ allowed: true });
});

test("scaling a managed object up, or suspending or resuming it, is an apply over it", () => {
  for (const action of ["suspend", "resume"] as const)
    expect(actionCheck(action, "CronJob", 0, "development", { checks: { "apply-managed": "type" } }, true)).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("scale", "Deployment", 3, "production", {}, true)).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("scale", "Deployment", 3, "development", { checks: { "apply-managed": "type" } }, true)).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("restart", "Deployment", 0, "development", {}, true)).toEqual({ allowed: true });
});

test("read-only mode refuses every action, the plain ones too", () => {
  for (const action of ["scale", "restart", "run", "suspend", "resume", "renew", "refresh", "sync", "cordon", "uncordon", "drain", "force-sync", "delete"] as const)
    expect(actionCheck(action, "Node", 2, "development", { readOnly: true }).allowed).toBe(false);
});

test("a delete names what goes too, and never a count it does not know", () => {
  expect(deletedWith("apps", "Deployment", [{}, {}, {}], 4)).toBe("This also deletes 3 pods and 4 ReplicaSets, with the rollback history.");
  expect(deletedWith("apps", "Deployment", [{}], undefined)).toBe("This also deletes 1 pod and its ReplicaSets, with the rollback history.");
  expect(deletedWith("apps", "StatefulSet", [])).toBe("This also deletes 0 pods.");
  expect(deletedWith("apps", "DaemonSet", null)).toBe("This also deletes its pods (you may not list them).");
  expect(deletedWith("batch", "CronJob", [{}, {}])).toBe("This also deletes 2 Jobs and their pods.");
  expect(deletedWith("cert-manager.io", "Certificate", [{}])).toBe("This also deletes 1 CertificateRequest.");
  // The children of a store are the ExternalSecrets that read from it, which stay.
  expect(deletedWith("external-secrets.io", "SecretStore", [{}, {}])).toBe("Any object it owns goes with it. Binnacle does not count what a SecretStore owns.");
  expect(deletedWith("", "Namespace", [])).toBe("Every object in the namespace goes with it.");
});

test("a delete of a Job counts its pods once they are known", () => {
  expect(deletedWith("batch", "Job", [])).toBe("This also deletes its pods, logs included.");
  expect(deletedWith("batch", "Job", [], 1)).toBe("This also deletes 1 pod, logs included.");
});

test("a delete of an Argo CD Application says what its resources finalizer does", () => {
  const app = (finalizers?: string[], server = "https://kubernetes.default.svc", resources: object[] = []) =>
    deletedWith("argoproj.io", "Application", [], undefined, {
      ...object(),
      metadata: { name: "shop", finalizers },
      spec: { destination: { server } },
      status: { resources },
    } as KubeObject);
  const finalizer = "resources-finalizer.argocd.argoproj.io";
  const resources = [{ kind: "Deployment" }, { kind: "Service", health: { status: "Healthy" } }, { kind: "Deployment" }, { kind: "Secret", health: { status: "Missing" } }];
  expect(app([finalizer], undefined, resources)).toBe(
    "Argo CD also deletes what this Application deployed: 3 objects (2 Deployment, 1 Service). Its resources finalizer asks for that.",
  );
  expect(app([`${finalizer}/background`], "https://10.0.0.9:6443")).toBe(
    "Argo CD also deletes what this Application deployed, on the cluster https://10.0.0.9:6443. Its resources finalizer asks for that.",
  );
  for (const none of [undefined, ["post-delete-finalizer.argocd.argoproj.io"]]) expect(app(none)).toMatch(/^What it deployed stays on the cluster/);
});

test("a delete of an ExternalSecret takes the Secret it owns", () => {
  const secret = (target?: object) => deletedWith("external-secrets.io", "ExternalSecret", [], undefined, object({ target } as KubeObject["spec"]));
  expect(secret()).toBe("This also deletes the Secret x, which it owns.");
  expect(secret({ name: "db" })).toBe("This also deletes the Secret db, which it owns.");
  expect(secret({ name: "db", creationPolicy: "Orphan" })).toBe("It does not own the Secret db, which stays (creation policy Orphan).");
});
