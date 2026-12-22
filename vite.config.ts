/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  // Vite keys its dependency cache on the lockfile, not on the imports. A dependency that a story starts to import
  // after the cache was built is optimized mid-run, and the reload that follows kills the story iframes still loading.
  optimizeDeps: { include: ["@tauri-apps/api/mocks"] },

  // Vitest replaces CSS with an empty string unless told otherwise; the contrast test reads the theme.
  test: {
    css: { include: /theme\/(tokens|base)\.css/ },
    // The agent worktrees under .claude/ are checkouts of other branches, with their own tests.
    exclude: [...configDefaults.exclude, ".claude/**"],
    projects: [
      { extends: true, test: { name: "unit" } },
      {
        extends: true,
        // Each story renders in Chromium and runs its play function and the axe checks.
        plugins: [storybookTest({ configDir: ".storybook" })],
        test: {
          name: "storybook",
          css: true,
          // The metrics stories wait out the 10 s query timeout.
          testTimeout: 20_000,
          browser: { enabled: true, headless: true, provider: playwright(), instances: [{ browser: "chromium" }] },
        },
      },
    ],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri` and Cargo's `target`
      ignored: ["**/src-tauri/**", "**/target/**"],
    },
  },
}));
