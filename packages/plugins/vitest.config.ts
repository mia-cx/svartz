import { defineConfig } from "vitest/config";

export default defineConfig({
  // CI runs every workspace's tests at once on one small runner, where the same test takes many times as long.
  test: { testTimeout: process.env.CI ? 60_000 : 15_000 },
});
