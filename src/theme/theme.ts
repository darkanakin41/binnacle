export const THEMES = [
  { id: "system", label: "System", tag: "Compass dark or light" },
  { id: "compass-dark", label: "Compass dark", tag: "Default" },
  { id: "compass-light", label: "Compass light" },
  { id: "nightwatch-dark", label: "Night watch", tag: "Dark only" },
  { id: "chart-dark", label: "Chart dark" },
  { id: "chart-light", label: "Chart light" },
  { id: "beacon-dark", label: "Beacon dark", tag: "High contrast" },
  { id: "beacon-light", label: "Beacon light", tag: "High contrast" },
] as const;

export type Theme = (typeof THEMES)[number]["id"];

const LIGHT = "(prefers-color-scheme: light)";

export function storedTheme(): Theme {
  const saved = window.__BINNACLE_THEME__;
  return THEMES.find((t) => t.id === saved)?.id ?? "compass-dark";
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.scheme =
    theme === "system" ? (matchMedia(LIGHT).matches ? "compass-light" : "compass-dark") : theme;
}

// System follows the desktop while the app runs; returns the unsubscribe.
export function followSystem(theme: Theme): () => void {
  if (theme !== "system") return () => {};
  const media = matchMedia(LIGHT);
  const apply = () => applyTheme("system");
  media.addEventListener("change", apply);
  return () => media.removeEventListener("change", apply);
}
