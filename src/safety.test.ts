import { describe, expect, test } from "vitest";
import type { Environment } from "./clusters";
import { confirmation, type Action, type Scope } from "./safety";

const ACTIONS: Action[] = ["delete", "scale-to-zero", "restart", "force-sync", "apply-managed", "apply-without-diff", "drain", "delete-namespace"];
const ELSEWHERE: Environment[] = ["staging", "integration", "development", "none"];
const SCOPES: Scope[] = ["object", "cluster"];

describe("outside production", () => {
  test.each(ELSEWHERE)("%s: drain and namespace deletion type the name by default, the rest confirm", (environment) => {
    for (const action of ACTIONS) {
      const typed = action === "drain" || action === "delete-namespace";
      expect(confirmation(action, "object", environment)).toEqual(typed ? { allowed: true, type: "object" } : { allowed: true });
    }
  });

  test.each(ELSEWHERE)("%s: each action follows its setting, and types the name of its scope", (environment) => {
    for (const action of ACTIONS)
      for (const scope of SCOPES) {
        expect(confirmation(action, scope, environment, { checks: { [action]: "type" } })).toEqual({ allowed: true, type: scope });
        expect(confirmation(action, scope, environment, { checks: { [action]: "confirm" } })).toEqual({ allowed: true });
      }
  });
});

describe("production", () => {
  test("types the resource name, or the cluster name for cluster-wide actions, whatever the settings", () => {
    for (const action of ACTIONS.filter((action) => action !== "apply-without-diff"))
      for (const scope of SCOPES) {
        expect(confirmation(action, scope, "production")).toEqual({ allowed: true, type: scope });
        expect(confirmation(action, scope, "production", { checks: { [action]: "confirm" } })).toEqual({ allowed: true, type: scope });
      }
  });

  test("never applies without a diff", () => {
    for (const scope of SCOPES) expect(confirmation("apply-without-diff", scope, "production")).toMatchObject({ allowed: false });
  });
});

test("read-only mode refuses every action in every environment", () => {
  for (const environment of [...ELSEWHERE, "production"] as Environment[])
    for (const action of ACTIONS)
      for (const scope of SCOPES)
        expect(confirmation(action, scope, environment, { readOnly: true, checks: { [action]: "confirm" } })).toEqual({
          allowed: false,
          reason: "Read-only mode is on for this cluster.",
        });
});
