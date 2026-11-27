import { defineConfig } from "@playwright/test";

/**
 * Staging e2e — targets a deployed API (staging by default, never production
 * without explicit owner approval). Fully skipped unless SMOKE_BASE_URL,
 * SMOKE_CLIENT_TOKEN and SMOKE_PROVIDER_TOKEN are set.
 * PowerShell: $env:SMOKE_BASE_URL='...'; $env:SMOKE_CLIENT_TOKEN='...'; $env:SMOKE_PROVIDER_TOKEN='...'; pnpm test:e2e
 */
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 120_000,
  retries: 0,
  reporter: "line",
  use: {
    baseURL: process.env.SMOKE_BASE_URL,
  },
});
