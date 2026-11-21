import { describe, expect, it } from "vitest";
import { problems, type OpenApi } from "./schema";

// Shaped as the API server publishes it: references wrapped in allOf, int-or-string as a oneOf.
const openApi: OpenApi = {
  components: {
    schemas: {
      "io.k8s.api.apps.v1.Deployment": {
        type: "object",
        properties: {
          apiVersion: { type: "string" },
          kind: { type: "string" },
          metadata: { allOf: [{ $ref: "#/components/schemas/ObjectMeta" }] },
          spec: { allOf: [{ $ref: "#/components/schemas/DeploymentSpec" }] },
        },
        "x-kubernetes-group-version-kind": [{ group: "apps", version: "v1", kind: "Deployment" }],
      },
      ObjectMeta: {
        type: "object",
        properties: { name: { type: "string" }, labels: { type: "object", additionalProperties: { type: "string" } } },
      },
      DeploymentSpec: {
        type: "object",
        required: ["selector"],
        properties: {
          replicas: { type: "integer" },
          paused: { type: "boolean" },
          selector: { type: "object", "x-kubernetes-preserve-unknown-fields": true },
          maxSurge: { allOf: [{ $ref: "#/components/schemas/IntOrString" }] },
          args: { type: "array", items: { type: "string" } },
        },
      },
      IntOrString: { oneOf: [{ type: "integer" }, { type: "string" }] },
    },
  },
};

const deployment = (spec: string) => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app: web
spec:
${spec}`;

const messages = (text: string) => problems(text, openApi).map(({ message }) => message);

describe("problems", () => {
  it("accepts an object that matches its schema", () => {
    expect(messages(deployment("  replicas: 2\n  paused: false\n  maxSurge: 25%\n  selector: { any: [thing] }\n  args: [a, b]\n"))).toEqual([]);
  });

  it("names unknown fields, wrong types and missing required fields", () => {
    expect(messages(deployment("  replicas: two\n  replicaz: 2\n  maxSurge: true\n  args: a\n"))).toEqual([
      "Deployment.spec.replicas: expected integer",
      "Unknown field Deployment.spec.replicaz",
      "Deployment.spec.maxSurge: expected integer or string",
      "Deployment.spec.args: expected list",
      "Deployment.spec is missing selector",
    ]);
  });

  it("marks where the problem is", () => {
    const text = deployment("  selector: {}\n  replicas: two\n");
    const [problem] = problems(text, openApi);
    expect(text.slice(problem.from, problem.to)).toBe("two");
  });

  it("reports YAML syntax errors without a schema", () => {
    expect(problems("a: [b\n")).not.toEqual([]);
    expect(problems("a: b\n")).toEqual([]);
  });

  it("checks nothing more for a kind the document does not describe", () => {
    expect(problems("apiVersion: v1\nkind: Pod\nspec: 3\n", openApi)).toEqual([]);
  });
});
