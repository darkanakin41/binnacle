// Writes the notes of every GitHub release to src/changelog/releases.json, which the app bundles to show them offline.
// The release builds run it after semantic-release created the release of the version they build. Uses GITHUB_TOKEN
// when set, as unauthenticated calls share a small rate limit per IP.
// Usage: node scripts/release-notes.mjs
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const OUT = "src/changelog/releases.json";
// shortcut: the first 100 releases only; follow the Link header past that many.
const RELEASES = "https://api.github.com/repos/darkanakin41/binnacle/releases?per_page=100";

/** The sections of a semantic-release body: without its version heading, which the app writes itself, or the bench table CI appends. */
export function notes(body) {
  return (body ?? "")
    .replace(/^## .*\n+/, "")
    .split(/^### Bench$/m)[0]
    .trim();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(RELEASES, {
    headers: { Accept: "application/vnd.github+json", ...(token && { Authorization: `Bearer ${token}` }) },
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${RELEASES}`);
  const releases = (await response.json())
    .filter((release) => !release.draft && !release.prerelease)
    .map((release) => ({ version: release.tag_name.replace(/^v/, ""), date: release.published_at.slice(0, 10), notes: notes(release.body) }));
  writeFileSync(OUT, `${JSON.stringify(releases, null, 2)}\n`);
  console.log(`${OUT}: ${releases.map(({ version }) => version).join(", ")}`);
}
