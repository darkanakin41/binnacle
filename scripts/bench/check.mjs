// Prints every benchmark metric against its baseline, and fails when a gating metric is worse than its baseline times
// the allowed ratio. Report-only metrics vary too much between runs of one commit to block a release. Lower is better.
// Usage: node scripts/bench/check.mjs <baseline.json> <results.json> [<summary.md>]
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// `baseline` maps "a.b.c" paths to { value, max_ratio, gate }; a row fails when its metric gates and is over or missing.
export function compare(baseline, results) {
  return Object.entries(baseline).map(([path, { value, max_ratio, gate }]) => {
    const current = path.split(".").reduce((node, key) => node?.[key], results);
    const limit = Math.round(value * max_ratio * 100) / 100;
    const over = typeof current !== "number" || current > limit;
    return { path, current, value, max_ratio, limit, gate, over, failed: gate && over };
  });
}

export function table(rows) {
  const ratio = ({ current, value }) => (typeof current === "number" && value > 0 ? (current / value).toFixed(2) : "-");
  const result = ({ current, over }) => (typeof current !== "number" ? "missing" : over ? "over" : "ok");
  return [
    "| Metric | Value | Baseline | Ratio | Limit | Mode | Result |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- |",
    ...rows.map((row) =>
      `| ${row.path} | ${row.current ?? "-"} | ${row.value} | ${ratio(row)} | ${row.limit} | ${row.gate ? "GATE" : "REPORT"} | ${result(row)} |`,
    ),
  ].join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baselineFile, resultsFile, summaryFile] = process.argv.slice(2);
  const rows = compare(...[baselineFile, resultsFile].map((file) => JSON.parse(readFileSync(file, "utf8"))));
  const summary = table(rows);
  console.log(summary);
  if (summaryFile) writeFileSync(summaryFile, `${summary}\n`);
  const failures = rows.filter((row) => row.failed);
  if (failures.length > 0) {
    console.error(`Benchmark regression in a gating metric:\n  ${failures.map((row) => row.path).join("\n  ")}`);
    process.exit(1);
  }
  console.log(`bench ok: ${rows.filter((row) => row.gate).length} gating metrics within their thresholds`);
}
