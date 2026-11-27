#!/usr/bin/env node
// Stamps versioned widget artifacts after `esbuild`:
//   dist/widget.js               -> movable channel file (what snippets load)
//   dist/widget-<version>.js     -> immutable release (never overwritten)
//   dist/channel.json            -> { channel: "v1", version, file, builtAt }
//   dist/versions.json           -> append-only history (rollback needs the *previous* file)
// Rollback = point the channel at the previous immutable file (or re-upload
// the previous channel file). No code change, no redeploy of visitors' sites.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "widget", "dist");
const { version } = JSON.parse(readFileSync(join(dir, "..", "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error(`refusing to stamp non-semver version: ${version}`);
  process.exit(1);
}
copyFileSync(join(dir, "widget.js"), join(dir, `widget-${version}.js`));
// Publish hygiene (SECURITY_CHECKLIST §13): only the channel file, the immutable
// version, channel.json and versions.json may be uploaded. tsc emits test files,
// sourcemaps and demos beside them — harmless locally, never on the CDN.
const keep = new Set(["widget.js", `widget-${version}.js`, "channel.json", "versions.json", "v1"]);
for (const f of readdirSync(dir)) {
  if (keep.has(f)) continue;
  const full = join(dir, f);
  try {
    unlinkSync(full);
  } catch {
    // Directories (e.g. a previous v1/) are handled below, never deleted blindly.
  }
}
const entry = {
  version,
  file: `widget-${version}.js`,
  builtAt: new Date().toISOString(),
  commit: (process.env.RENDER_GIT_COMMIT ?? process.env.BUILD_COMMIT ?? "dev").slice(0, 12),
};
writeFileSync(join(dir, "channel.json"), JSON.stringify({ channel: "v1", ...entry }, null, 2));
// Release ledger lives in the repo (committed with each release) so clean
// rebuilds never lose the "previous good" pointer; dist/ gets a copy.
const repoHistPath = join(dir, "..", "versions.json");
const repoHist = existsSync(repoHistPath) ? JSON.parse(readFileSync(repoHistPath, "utf8")) : [];
if (!repoHist.some((h) => h.version === entry.version && h.commit === entry.commit)) {
  repoHist.push(entry);
}
const hist = repoHist.slice(-20);
writeFileSync(repoHistPath, JSON.stringify(hist, null, 2));
writeFileSync(join(dir, "versions.json"), JSON.stringify(hist, null, 2));
// The snippet loads {cdn}/v1/widget.js. Ship it as a real file so the channel
// works on ANY static host with zero rewrite rules (a host rewrite stays an
// optional extra, never a requirement). Rollback = republish the previous
// immutable file over dist/v1/widget.js + purge that single path.
mkdirSync(join(dir, "v1"), { recursive: true });
copyFileSync(join(dir, "widget.js"), join(dir, "v1", "widget.js"));
console.log(`widget channel v1 -> widget-${version}.js (${hist.length} release(s) on record)`);
