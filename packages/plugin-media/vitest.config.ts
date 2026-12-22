import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // A real Worker, D1 and R2 start for each file. CI runs every workspace's tests at once on one small runner, where
    // the same test takes several times as long.
    testTimeout: process.env.CI ? 60_000 : 15_000,
    hookTimeout: process.env.CI ? 60_000 : 15_000,
    include: ["tests/**/*.test.ts"],
  },
});
