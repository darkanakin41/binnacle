import { describe, expect, test } from "vitest";
import { compareVersions, newerThan, viewWhatsNew, whatsNewView } from "./changelog";

const release = (version: string) => ({ version, date: "2026-11-27", notes: "" });
const releases = ["1.10.0", "1.9.2", "1.9.0", "1.2.0"].map(release);

describe("newerThan", () => {
  test("lists only the versions newer than the last one seen, up to the current one, newest first", () => {
    expect(newerThan(releases, "1.2.0", "1.9.2").map(({ version }) => version)).toEqual(["1.9.2", "1.9.0"]);
  });

  test("lists none when the last one seen is the current one", () => {
    expect(newerThan(releases, "1.10.0", "1.10.0")).toEqual([]);
  });
});

test("compares each part of a version as a number", () => {
  expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
  expect(compareVersions("0.5.0", "0.6.0")).toBeLessThan(0);
  expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
});

test("keeps the last version seen in the view of what is new", () => {
  expect(viewWhatsNew(whatsNewView("0.5.0"))).toBe("0.5.0");
  expect(viewWhatsNew("changelog")).toBeUndefined();
});
