import bundled from "./changelog/releases.json";

/** The notes of a release, as semantic-release writes them in Markdown. */
export type Release = { version: string; date: string; notes: string };

/** Every release the build bundled, newest first. */
export const RELEASES: Release[] = bundled;

export const CHANGELOG_VIEW = "changelog";
const WHATS_NEW = "whats-new:";

/** The view of what is new since `lastSeen`, which it keeps so a restored layout shows the same versions. */
export const whatsNewView = (lastSeen: string) => WHATS_NEW + lastSeen;
export const viewWhatsNew = (view: string) => (view.startsWith(WHATS_NEW) ? view.slice(WHATS_NEW.length) : undefined);

// shortcut: compares major.minor.patch only, as main releases carry no pre-release tag; use a semver library if they do.
export function compareVersions(a: string, b: string) {
  const [x, y] = [a, b].map((version) => version.split(/[.-]/).slice(0, 3).map(Number));
  return x.map((part, i) => part - y[i]).find((difference) => difference !== 0) ?? 0;
}

/** The releases after `lastSeen` up to `current`, in the order given. */
export const newerThan = (releases: Release[], lastSeen: string, current: string) =>
  releases.filter(({ version }) => compareVersions(version, lastSeen) > 0 && compareVersions(version, current) <= 0);
