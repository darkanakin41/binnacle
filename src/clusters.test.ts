import { expect, test } from "vitest";
import { allowedNamespaces, environmentOf, readOnlyWhileDown } from "./clusters";

test("marks the environment by the context name, ignoring case", () => {
  expect(environmentOf("eks-PROD-eu")).toBe("production");
  expect(environmentOf("work-staging")).toBe("staging");
  expect(environmentOf("int-1")).toBe("integration");
  expect(environmentOf("homelab-dev")).toBe("development");
  expect(environmentOf("k3d-homelab")).toBe("none");
});

test("makes a cluster read-only while it is down, keeping its other settings", () => {
  const settings = { name: "lab", safety: { checks: { delete: "type" as const } } };
  expect(readOnlyWhileDown(settings, true)).toEqual({ name: "lab", safety: { checks: { delete: "type" }, readOnly: true } });
  expect(readOnlyWhileDown(undefined, true)).toEqual({ safety: { readOnly: true } });
  expect(readOnlyWhileDown(settings, false)).toBe(settings);
});

test("puts production first when several rules match", () => {
  expect(environmentOf("dev-to-prod")).toBe("production");
  expect(environmentOf("staging-dev")).toBe("staging");
});

test("lets the environment set by hand win over the name", () => {
  expect(environmentOf("work-prod", { environment: "development" })).toBe("development");
  expect(environmentOf("homelab", { environment: "production" })).toBe("production");
  expect(environmentOf("work-prod", { environment: "none" })).toBe("none");
  expect(environmentOf("work-prod", { name: "renamed" })).toBe("production");
});

test("offers the namespaces of the allow list that the deny list leaves", () => {
  const all = ["default", "kube-system", "kube-public", "apps", "apps.v2"];
  expect(allowedNamespaces(all)).toEqual(all);
  expect(allowedNamespaces(all, { deny: ["kube-*"] })).toEqual(["default", "apps", "apps.v2"]);
  expect(allowedNamespaces(all, { allow: ["apps*", "default"], deny: ["apps.v2"] })).toEqual(["default", "apps"]);
  expect(allowedNamespaces(all, { allow: ["apps.v2"] })).toEqual(["apps.v2"]);
  expect(allowedNamespaces(["appsxv2"], { allow: ["apps.v2"] })).toEqual([]);
});
