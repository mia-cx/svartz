import { defineConfig } from "vitest/config";

export default defineConfig({
  // Most tests run git, and some bring over hundreds of files, which takes a busy machine longer than Vitest's 5 seconds.
  test: { testTimeout: process.env.CI ? 60_000 : 15_000 },
});
