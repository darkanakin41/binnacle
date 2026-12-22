import { expect, test } from "vitest";
import { changeBetween } from "./YamlView";

test.each([
  ["a: 1\nb: 2\n", "a: 1\nb: 3\n"],
  ["a: 1\n", "a: 1\nb: 2\n"],
  ["a: 1\nb: 2\n", "b: 2\n"],
  ["aa", "aaa"],
  ["", "a"],
  ["a", ""],
])("replaces only what differs between %j and %j", (before, after) => {
  const { from, to, insert } = changeBetween(before, after)!;
  expect(before.slice(0, from) + insert + before.slice(to)).toBe(after);
  expect(Math.min(to - from, insert.length)).toBeLessThanOrEqual(1);
});

test("replaces nothing in an equal text", () => {
  expect(changeBetween("a", "a")).toBeUndefined();
});
