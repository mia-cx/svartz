import { svelte } from "@sveltejs/vite-plugin-svelte";
import { playwright } from "@vitest/browser-playwright";
import type { BrowserCommand } from "vitest/node";
import { defineConfig, type Plugin } from "vitest/config";
import { createEditsSite, seedEdits, seedReviews, type Viewer } from "./tests/edits-harness";

/**
 * The Recent edits and Submissions panels' browser tests render what the real dashboard answers over a seeded mirror
 * on a real D1: `editsPage` answers a page as one of the harness's viewers. The site starts on the first call.
 */
let site: ReturnType<typeof createEditsSite> | undefined;
const editsSite = () => site ??= createEditsSite().then(async (created) => (await seedEdits(created), await seedReviews(created), created));
const editsPage: BrowserCommand<[viewer: Viewer, path: string]> = async (_context, viewer, path) => (await editsSite()).page(viewer, path);
const disposeEditsSite: Plugin = {
  name: "submissions:dispose-edits-site",
  async closeBundle() {
    await (await site)?.dispose();
  },
};

/**
 * Micromark's entity decoder in its `worker` build, as tsup bundles the preview worker: its `browser` build needs a
 * `document`, which the worker lacks. Both Vite and its dependency pre-bundling load the one in place of the other.
 */
const DOM_DECODER = /decode-named-character-reference[\\/]index\.dom\.js$/;
const WORKER_DECODER = 'export * from "./index.js";';
const workerEntities: Plugin = {
  name: "submissions:worker-entities",
  load: (id) => (DOM_DECODER.test(id) ? WORKER_DECODER : undefined),
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          // A real D1 starts and migrates in each site. CI runs every workspace's tests at once on one small runner,
          // where the same test takes several times as long.
          testTimeout: process.env.CI ? 60_000 : 15_000,
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/**/*.browser.test.ts"],
        },
      },
      {
        // The Split preview's tests render through @svartz/ui's Svelte content components.
        plugins: [svelte(), workerEntities, disposeEditsSite],
        optimizeDeps: {
          // Found only once Split starts the worker; bundled up front so Vite doesn't reload the page mid-test.
          include: ["@svartz/plugins/preview"],
          esbuildOptions: {
            plugins: [{
              name: "submissions:worker-entities",
              setup(build) {
                build.onLoad({ filter: DOM_DECODER }, () => ({ contents: WORKER_DECODER }));
              },
            }],
          },
        },
        test: {
          name: "browser",
          include: ["tests/**/*.browser.test.ts"],
          testTimeout: process.env.CI ? 60_000 : 15_000,
          // An assertion waits a second by default, which a preview takes to arrive on that same busy runner.
          expect: { poll: { timeout: process.env.CI ? 10_000 : 1000 } },
          browser: {
            enabled: true,
            provider: playwright(),
            instances: [{ browser: "chromium", headless: true }],
            commands: { editsPage },
          },
        },
      },
    ],
  },
});
