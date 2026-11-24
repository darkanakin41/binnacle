import { expect, test } from "vitest";
import type { KubeObject } from "./components/organisms/ResourceDetail/summary";
import { selectorOf } from "./logs";

const workload = (selector?: object) => ({ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web" }, spec: { selector } }) as KubeObject;

test("writes a workload's label selector with its expressions", () => {
  const selector = {
    matchLabels: { app: "web" },
    matchExpressions: [
      { key: "tier", operator: "In", values: ["a", "b"] },
      { key: "env", operator: "NotIn", values: ["dev"] },
      { key: "canary", operator: "Exists" },
      { key: "legacy", operator: "DoesNotExist" },
    ],
  };
  expect(selectorOf(workload(selector))).toBe("app=web,tier in (a,b),env notin (dev),canary,!legacy");
  expect(selectorOf(workload({ matchExpressions: [{ key: "tier", operator: "In", values: ["a"] }] }))).toBe("tier in (a)");
  expect(selectorOf(workload({}))).toBeUndefined();
  expect(selectorOf(workload())).toBeUndefined();
  expect(selectorOf(workload({ matchExpressions: [{ key: "k", operator: "Gt" }] }))).toBeUndefined();
});
