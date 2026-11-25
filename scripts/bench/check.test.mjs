import { expect, test } from "vitest";
import { compare, table } from "./check.mjs";

const baseline = {
  "core.list.alloc_mb": { value: 100, max_ratio: 1.5, gate: true },
  "core.list.first_page_ms": { value: 100, max_ratio: 1.5, gate: false },
};
const failed = (results) => compare(baseline, results).filter((row) => row.failed).map((row) => row.path);

test("accepts metrics within their thresholds", () => {
  expect(failed({ core: { list: { alloc_mb: 150, first_page_ms: 150 } } })).toEqual([]);
});

test("fails a gating metric past its threshold or missing", () => {
  expect(failed({ core: { list: { alloc_mb: 151, first_page_ms: 100 } } })).toEqual(["core.list.alloc_mb"]);
  expect(failed({ core: { list: { first_page_ms: 100 } } })).toEqual(["core.list.alloc_mb"]);
});

test("passes a report-only metric past its threshold, and prints it", () => {
  const rows = compare(baseline, { core: { list: { alloc_mb: 100, first_page_ms: 400 } } });
  expect(rows.filter((row) => row.failed)).toEqual([]);
  expect(table(rows)).toContain("| core.list.first_page_ms | 400 | 100 | 4.00 | 150 | REPORT | over |");
  expect(table(rows)).toContain("| core.list.alloc_mb | 100 | 100 | 1.00 | 150 | GATE | ok |");
});
