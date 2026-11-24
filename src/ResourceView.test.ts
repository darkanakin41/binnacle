import { expect, test } from "vitest";
import { namedPorts, resourceView, viewResource } from "./ResourceView";

test("names the view of an object and reads it back, even from a context with slashes", () => {
  const pod = { context: "arn:aws:eks:eu-west-1:1:cluster/prod", group: "", kind: "Pod", namespace: "apps", name: "web-1" };
  expect(resourceView(pod)).toBe("resource:arn:aws:eks:eu-west-1:1:cluster/prod//Pod/apps/web-1");
  expect(viewResource(resourceView(pod))).toEqual(pod);
  expect(viewResource("kind:/Pod")).toBeUndefined();
});

test("lists the ports of a Service, or the container ports of a Pod, with their names", () => {
  expect(namedPorts({ spec: { ports: [{ port: 80, name: "http", targetPort: 8080 }, { port: 9090 }] } } as never)).toEqual([
    { port: 80, name: "http" },
    { port: 9090, name: undefined },
  ]);
  expect(namedPorts({ spec: { containers: [{ ports: [{ containerPort: 8080, name: "http" }] }, {}] } } as never)).toEqual([{ port: 8080, name: "http" }]);
  expect(namedPorts(undefined)).toEqual([]);
});
