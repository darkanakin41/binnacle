import { expect, test } from "vitest";
import { groupKinds, pluralLabel } from "./kinds";

const kind = (group: string, kind: string, plural: string, locked = false) => ({ group, kind, plural, locked });

test("names a kind by its plural in the case of the kind", () => {
  expect(pluralLabel("NetworkPolicy", "networkpolicies")).toBe("NetworkPolicies");
  expect(pluralLabel("Endpoints", "endpoints")).toBe("Endpoints");
  expect(pluralLabel("IngressRoute", "ingressroutes")).toBe("IngressRoutes");
});

test("puts served kinds in their group, custom resources under their API group, and hides the rest", () => {
  const { groups, custom, all } = groupKinds([
    kind("apps", "Deployment", "deployments"),
    kind("", "Pod", "pods"),
    kind("", "Secret", "secrets", true),
    kind("events.k8s.io", "Event", "events"),
    kind("traefik.io", "Middleware", "middlewares"),
    kind("traefik.io", "IngressRoute", "ingressroutes"),
    kind("cert-manager.io", "Certificate", "certificates"),
  ]);

  expect(groups.map((group) => [group.id, group.kinds.map((kind) => kind.label)])).toEqual([
    ["workloads", ["Pods", "Deployments"]],
    ["config", ["Secrets"]],
  ]);
  expect(groups[1].kinds[0].locked).toBe(true);
  expect(custom.map((group) => [group.title, group.kinds.map((kind) => kind.label)])).toEqual([
    ["cert-manager.io", ["Certificates"]],
    ["traefik.io", ["IngressRoutes", "Middlewares"]],
  ]);
  expect(all.map((kind) => kind.id)).toContain("events.k8s.io/Event");
});
