import { expect, test } from "vitest";
import { notes, withDraft } from "./release-notes.mjs";

test("keeps the sections of a release body, without its version heading or the bench table", () => {
  const body = "## [0.6.0](https://example.com) (2026-11-27)\n\n### Features\n\n* add it\n\n\n### Bench\n\n| Metric |\n";
  expect(notes(body)).toBe("### Features\n\n* add it");
});

test("reads an empty body, as a release created by hand has", () => {
  expect(notes("")).toBe("");
  expect(notes(null)).toBe("");
});

test("adds the draft of the version being built, which the API hides from the builds", () => {
  const published = [{ version: "0.13.0", date: "2026-12-22", notes: "old" }];
  expect(withDraft(published, "v0.14.0", "## [0.14.0](https://example.com)\n\n### Features\n\n* add it\n", "2026-12-23")).toEqual([
    { version: "0.14.0", date: "2026-12-23", notes: "### Features\n\n* add it" },
    ...published,
  ]);
  expect(withDraft(published, "v0.13.0", "again", "2026-12-23")).toBe(published);
  expect(withDraft(published, undefined, undefined, "2026-12-23")).toBe(published);
});
