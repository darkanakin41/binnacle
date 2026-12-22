import { expect, test } from "vitest";
import { tagOf, templateChanges, type PodTemplate } from "./revisions";

const template = (container: object = {}, more: Partial<PodTemplate> = {}): PodTemplate => ({
  spec: { containers: [{ name: "web", image: "web:1", env: [{ name: "LOG", value: "info" }], resources: { requests: { memory: "128Mi" } }, ...container }] },
  ...more,
});

test("the changes between two templates read in a few words", () => {
  expect(templateChanges(template(), template())).toEqual([]);
  expect(templateChanges(template(), template({ image: "web:2", env: [{ name: "LOG", value: "debug" }, { name: "NEW", value: "1" }] }))).toEqual(["Image", "2 variables"]);
  expect(templateChanges(template(), template({ resources: { requests: { memory: "256Mi" }, limits: { cpu: "1" } } }))).toEqual(["Memory request", "CPU limit"]);
  expect(templateChanges(template(), template({ args: ["-v"] }))).toEqual(["Container settings"]);
  expect(templateChanges(template(), { spec: { ...template().spec, containers: [...template().spec.containers, { name: "side", image: "side:1" }], volumes: [] } })).toEqual(["Containers", "Volumes"]);
});

test("a restart alone is told from another annotation", () => {
  const restarted = { "kubectl.kubernetes.io/restartedAt": "2026-12-01T10:00:00Z" };
  expect(templateChanges(template(), template({}, { metadata: { annotations: restarted } }))).toEqual(["Restart only"]);
  expect(templateChanges(template(), template({ image: "web:2" }, { metadata: { annotations: restarted } }))).toEqual(["Image"]);
  expect(templateChanges(template(), template({}, { metadata: { annotations: { ...restarted, checksum: "a" } } }))).toEqual(["Annotations"]);
});

test("the tag of an image, or its digest", () => {
  expect(tagOf("registry.lan:5000/shop/web:1.18.3")).toBe("1.18.3");
  expect(tagOf("web:1.18.3@sha256:0123456789abcdef")).toBe("1.18.3");
  expect(tagOf("registry.lan:5000/shop/web@sha256:0123456789abcdef")).toBe("sha256:0123456");
  expect(tagOf("registry.lan:5000/shop/web")).toBe("latest");
});
