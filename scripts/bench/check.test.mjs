import { expect, test } from "vitest";
import { regressions } from "./check.mjs";

const baseline = { "core.list.first_page_ms": { value: 100, max_ratio: 1.5 } };

test("accepts a metric within its threshold", () => {
  expect(regressions(baseline, { core: { list: { first_page_ms: 150 } } })).toEqual([]);
});

test("reports a metric past its threshold or missing", () => {
  expect(regressions(baseline, { core: { list: { first_page_ms: 151 } } })).toEqual([
    "core.list.first_page_ms: 151 > 150 (baseline 100 x 1.5)",
  ]);
  expect(regressions(baseline, { core: {} })).toEqual(["core.list.first_page_ms: missing from the results"]);
});
