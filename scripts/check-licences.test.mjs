import { expect, test } from "vitest";
import { isAllowed } from "./check-licences.mjs";

test("accepts an allowed licence or a choice that includes one", () => {
  expect(isAllowed("MIT")).toBe(true);
  expect(isAllowed("(MIT OR GPL-3.0-only)")).toBe(true);
  expect(isAllowed("MIT AND ISC")).toBe(true);
});

test("rejects a licence outside the allowlist", () => {
  expect(isAllowed("GPL-3.0-only")).toBe(false);
  expect(isAllowed("MIT AND GPL-3.0-only")).toBe(false);
  expect(isAllowed("Unknown")).toBe(false);
});
