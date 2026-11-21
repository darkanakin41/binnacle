import { expect, test } from "vitest";
import { denial } from "./access";

test("a denial names the verb, the object and the namespace, with the kubectl check and a request", () => {
  expect(denial("k3d-lab", { verb: "delete", group: "", plural: "pods", namespace: "default", name: "web" }, "no RoleBinding")).toEqual({
    reason: "Your user on k3d-lab may not delete pods/web in default. no RoleBinding",
    command: "kubectl auth can-i delete pods/web -n default --context k3d-lab",
    request: "Please grant me delete on pods/web in default on the cluster k3d-lab.\nCheck it with: kubectl auth can-i delete pods/web -n default --context k3d-lab",
  });
});

test("a kind of an API group is named as kubectl names it, and a cluster-scoped one has no namespace", () => {
  expect(denial("lab", { verb: "list", group: "apps", plural: "deployments" }).command).toBe("kubectl auth can-i list deployments.apps --context lab");
});

test("a context name the shell would split is quoted", () => {
  expect(denial("it's prod", { verb: "list", group: "", plural: "secrets" }).command).toBe(`kubectl auth can-i list secrets --context 'it'\\''s prod'`);
});

test("a subresource, such as a pod's exec, is checked with --subresource", () => {
  const { reason, command } = denial("lab", { verb: "create", group: "", plural: "pods", namespace: "default", name: "web", subresource: "exec" });
  expect(reason).toBe("Your user on lab may not create pods/web/exec in default.");
  expect(command).toBe("kubectl auth can-i create pods/web --subresource=exec -n default --context lab");
});
