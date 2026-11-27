/** A release newer than the running build, as `check_update` returns it. */
export type Available = { version: string; notes: string | null; installable: boolean };

/** What the status bar shows of an update; the state is undefined once the user dismissed it. */
export type UpdateState =
  | { available: Available }
  | { downloading: Available; downloaded: number; total: number | null }
  | { error: string }
  | { upToDate: true };

/** The global settings of Settings > General, and the last version the user ran, from `settings.json`. */
export type AppSettings = { checkUpdates?: boolean; lastSeenVersion?: string };

/** Where a build that cannot replace itself, such as a .deb, gets the new version. */
export const RELEASES_URL = "https://github.com/darkanakin41/binnacle/releases/latest";

/** On by default: only a user who turned it off in Settings opts out. */
export const checksOnStart = (settings: AppSettings) => settings.checkUpdates !== false;

/** The share of the download done, in whole percent, or undefined while the size is unknown. */
export const percent = (downloaded: number, total: number | null) => (total ? Math.min(100, Math.floor((downloaded / total) * 100)) : undefined);
