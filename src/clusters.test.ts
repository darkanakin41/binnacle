import { expect, test } from "vitest";
import { environmentOf } from "./clusters";

test("marks the environment by the context name, ignoring case", () => {
  expect(environmentOf("eks-PROD-eu")).toBe("production");
  expect(environmentOf("work-staging")).toBe("staging");
  expect(environmentOf("int-1")).toBe("integration");
  expect(environmentOf("homelab-dev")).toBe("development");
  expect(environmentOf("k3d-homelab")).toBe("none");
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
