import { loadEnv } from "./env.js";
import { log } from "./runtime/logger.js";

/**
 * Background worker entry (second process of the same image).
 * pg-boss jobs (expiry, tombstone/purge, outbox, re-index) attach here in staging;
 * locally it boots, validates env, and idles so the host topology is identical.
 */
const env = loadEnv();
log("info", "ragbot-worker up", { backend: env.STORE_BACKEND, model: env.GEMINI_MODEL });

let stopped = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (stopped) return;
    stopped = true;
    log("info", "ragbot-worker shutting down", { signal: sig });
    process.exit(0);
  });
}

// Keep the process alive; job schedulers replace this heartbeat at staging.
setInterval(() => {
  if (!stopped) log("info", "ragbot-worker heartbeat");
}, 60_000).unref();
