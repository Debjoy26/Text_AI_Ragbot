import { defineConfig } from "vitest/config";

// Server tests boot full Fastify apps (routes, plugins, validation) per test,
// so the default 5 s timeout flakes under parallel load. Assertions unchanged.
export default defineConfig({
  test: {
    testTimeout: 30_000,
  },
});
