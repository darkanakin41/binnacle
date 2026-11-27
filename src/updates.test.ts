import { describe, expect, it } from "vitest";
import { checksOnStart, percent } from "./updates";

describe("checksOnStart", () => {
  it("checks unless the user turned it off", () => {
    expect(checksOnStart({})).toBe(true);
    expect(checksOnStart({ checkUpdates: true })).toBe(true);
    expect(checksOnStart({ checkUpdates: false })).toBe(false);
  });
});

describe("percent", () => {
  it("is unknown without a size and never passes 100", () => {
    expect(percent(10, null)).toBeUndefined();
    expect(percent(1, 3)).toBe(33);
    expect(percent(5, 4)).toBe(100);
  });
});
