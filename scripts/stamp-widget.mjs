#!/usr/bin/env node
// Stamps versioned widget artifacts after `esbuild`:
//   dist/widget.js               -> movable channel file (what snippets load)
//   dist/widget-<version>.js     -> immutable release (never overwritten)
//   dist/channel.json            -> { channel: "v1", version, file, builtAt }
//   dist/versions.json           -> append-only history (rollback needs the *previous* file)
// Rollback = point the channel at the previous immutable file (or re-upload
// the previous channel file). No code change, no redeploy of visitors' sites.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "widget", "dist");
const { version } = JSON.parse(readFileSync(join(dir, "..", "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error(`refusing to stamp non-semver version: ${version}`);
  process.exit(1);
}
copyFileSync(join(dir, "widget.js"), join(dir, `widget-${version}.js`));
copyFileSync(join(dir, "..", "demo.html"), join(dir, "demo.html")); // local preview only, never uploaded to the CDN
const entry = {
  version,
  file: `widget-${version}.js`,
  builtAt: new Date().toISOString(),
  commit: (process.env.RENDER_GIT_COMMIT ?? process.env.BUILD_COMMIT ?? "dev").slice(0, 12),
};
writeFileSync(join(dir, "channel.json"), JSON.stringify({ channel: "v1", ...entry }, null, 2));
const histPath = join(dir, "versions.json");
const hist = existsSync(histPath) ? JSON.parse(readFileSync(histPath, "utf8")) : [];
hist.push(entry);
writeFileSync(join(dir, "versions.json"), JSON.stringify(hist.slice(-20), null, 2));
console.log(`widget channel v1 -> widget-${version}.js (${hist.length} release(s) on record)`);
