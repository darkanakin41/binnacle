import { expect, test } from "vitest";
import { notes } from "./release-notes.mjs";

test("keeps the sections of a release body, without its version heading or the bench table", () => {
  const body = "## [0.6.0](https://example.com) (2026-11-27)\n\n### Features\n\n* add it\n\n\n### Bench\n\n| Metric |\n";
  expect(notes(body)).toBe("### Features\n\n* add it");
});

test("reads an empty body, as a release created by hand has", () => {
  expect(notes("")).toBe("");
  expect(notes(null)).toBe("");
});
