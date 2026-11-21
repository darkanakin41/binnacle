import { expect, test } from "vitest";
import { resourceView, viewResource } from "./ResourceView";

test("names the view of an object and reads it back, even from a context with slashes", () => {
  const pod = { context: "arn:aws:eks:eu-west-1:1:cluster/prod", group: "", kind: "Pod", namespace: "apps", name: "web-1" };
  expect(resourceView(pod)).toBe("resource:arn:aws:eks:eu-west-1:1:cluster/prod//Pod/apps/web-1");
  expect(viewResource(resourceView(pod))).toEqual(pod);
  expect(viewResource("kind:/Pod")).toBeUndefined();
});
