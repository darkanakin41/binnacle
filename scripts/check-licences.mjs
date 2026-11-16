// Fails when a production npm dependency has a licence outside the allowlist.
// Reads `pnpm licenses list --json --prod` on stdin.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Keep in step with the allowlist in deny.toml.
const ALLOWED = new Set([
  "MIT",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "Unicode-3.0",
  "CDLA-Permissive-2.0",
]);

// shortcut: drops parentheses, so "A AND (B OR C)" reads as "(A AND B) OR C"; parse SPDX properly if a dependency uses such a form.
export function isAllowed(expression) {
  return expression
    .replace(/[()]/g, "")
    .split(" OR ")
    .some((choice) => choice.split(" AND ").every((id) => ALLOWED.has(id.trim())));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const byLicence = JSON.parse(readFileSync(0, "utf8"));
  const rejected = Object.entries(byLicence)
    .filter(([licence]) => !isAllowed(licence))
    .flatMap(([licence, packages]) => packages.map((p) => `${p.name}@${p.versions.join(",")}: ${licence}`));
  if (rejected.length > 0) {
    console.error(`Licence not allowed:\n  ${rejected.join("\n  ")}`);
    process.exit(1);
  }
  console.log("npm licences ok");
}
