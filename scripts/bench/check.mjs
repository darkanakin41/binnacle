// Fails when a benchmark metric is worse than its baseline times the allowed ratio. Lower is better for every metric.
// Usage: node scripts/bench/check.mjs <baseline.json> <results.json>
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Returns one message per metric that regressed or is missing; `baseline` maps "a.b.c" paths to { value, max_ratio }.
export function regressions(baseline, results) {
  return Object.entries(baseline).flatMap(([path, { value, max_ratio }]) => {
    const current = path.split(".").reduce((node, key) => node?.[key], results);
    if (typeof current !== "number") return [`${path}: missing from the results`];
    const limit = Math.round(value * max_ratio * 100) / 100;
    return current > limit ? [`${path}: ${current} > ${limit} (baseline ${value} x ${max_ratio})`] : [];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseline, results] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8")));
  const failures = regressions(baseline, results);
  if (failures.length > 0) {
    console.error(`Benchmark regression:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`bench ok: ${Object.keys(baseline).length} metrics within their thresholds`);
}
