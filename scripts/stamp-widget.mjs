#!/usr/bin/env node
// Stamps versioned widget artifacts after `esbuild`:
//   dist/widget.js               -> movable channel file (what snippets load)
//   dist/widget-<version>.js     -> immutable release (never overwritten)
//   dist/channel.json            -> { channel: "v1", version, file, builtAt }
// Rollback = point the channel at the previous immutable file (or re-upload
// the previous channel file). No code change, no redeploy of visitors' sites.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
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
writeFileSync(
  join(dir, "channel.json"),
  JSON.stringify({ channel: "v1", version, file: `widget-${version}.js`, builtAt: new Date().toISOString() }, null, 2),
);
console.log(`widget channel v1 -> widget-${version}.js`);
