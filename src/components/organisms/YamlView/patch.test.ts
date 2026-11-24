import { describe, expect, it } from "vitest";
import { mergePatch } from "./patch";

describe("mergePatch", () => {
  it("keeps only the changed fields, removed ones as null and changed lists whole", () => {
    const from = { metadata: { name: "web", labels: { a: "1", b: "2" } }, spec: { replicas: 1, args: ["-v"], paused: false } };
    const to = { metadata: { name: "web", labels: { a: "1" } }, spec: { replicas: 3, args: ["-v", "-q"], paused: false, minReadySeconds: 5 } };
    expect(mergePatch(from, to)).toEqual({ metadata: { labels: { b: null } }, spec: { replicas: 3, args: ["-v", "-q"], minReadySeconds: 5 } });
  });

  it("is empty when nothing changed", () => {
    expect(mergePatch({ spec: { args: ["-v"] } }, { spec: { args: ["-v"] } })).toEqual({});
  });
});
