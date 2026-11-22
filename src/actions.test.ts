import { expect, test } from "vitest";
import { actionCheck, externalSecretOf, objectActions } from "./actions";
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
});

test("scaling a managed object up is an apply over it", () => {
  expect(actionCheck("scale", "Deployment", 3, "production", {}, true)).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("scale", "Deployment", 3, "development", { checks: { "apply-managed": "type" } }, true)).toEqual({ allowed: true, type: "object" });
  expect(actionCheck("restart", "Deployment", 0, "development", {}, true)).toEqual({ allowed: true });
});

test("read-only mode refuses every action, the plain ones too", () => {
  for (const action of ["scale", "restart", "renew", "refresh", "sync", "cordon", "uncordon", "drain", "force-sync", "delete"] as const)
    expect(actionCheck(action, "Node", 2, "development", { readOnly: true }).allowed).toBe(false);
});
