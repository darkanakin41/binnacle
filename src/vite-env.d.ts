/// <reference types="vite/client" />

interface Window {
  /** The saved theme, which the app sets before the page loads; null before the first choice. */
  __BINNACLE_THEME__?: string | null;
}
