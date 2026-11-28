#!/usr/bin/env node
// Local secret scanner: `pnpm secret-scan`. Zero dependencies, runs offline.
// Fails on high-confidence secret patterns; placeholders (YOUR-*, example.*,
// test-* fixtures, dev defaults in .env.example) are explicitly allowlisted.
// This complements (not replaces) gitleaks in CI (.github/workflows/secret-scan.yml).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".pnpm-store", "coverage"]);
// Local env files hold REAL secrets by design (gitignored, never committed) —
// scanning them would fail the gate for every correctly-configured machine.
// Their tracked template (.env.example) is still scanned.
const SKIP_FILES = new Set(["pnpm-lock.yaml", ".env", ".env.local"]);
const MAX_BYTES = 500_000;

const PATTERNS = [
  ["private key", /-----BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY-----/],
  ["aws access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["github token", /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/],
  ["github fine-grained pat", /\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ["slack token", /\bxox[bpas]-[A-Za-z0-9-]{10,}/],
  ["stripe live key", /\bsk-live-[A-Za-z0-9]{10,}/],
  ["mongodb uri with creds", /mongodb(\+srv)?:\/\/[^/\s:]+:[^/\s@]+@/i],
  ["postgres uri with creds", /postgres(ql)?:\/\/[^/\s:]+:[^/\s@]+@/i],
  ["generic assigned secret", /(password|passwd|api[_-]?key|client[_-]?secret)\s*[:=]\s*['"][^'"]{8,}['"]/i],
];

// Matches containing these are docs/fixtures, never real secrets.
const ALLOWLIST = [/YOUR[-_]/i, /your-(db-)?password/i, /example\.(com|org)/i, /placeholder/i, /test-turnstile-pass/, /test-(provider|client)/, /p3-dev-/, /xxx+/i, /<[^>]*>/,
  // Universal local-dev dummy (Postgres default creds on localhost) and single-char test fixtures.
  /postgres:postgres@localhost/, /:\/\/u:p@/];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) yield* walk(full);
    else if (st.isFile() && st.size <= MAX_BYTES && !SKIP_FILES.has(entry)) yield full;
  }
}

let hits = 0;
for (const file of walk(ROOT)) {
  let text;
  try {
    text = readFileSync(file, "utf8");
    if (text.includes("\0")) continue; // binary
  } catch {
    continue;
  }
  const rel = relative(ROOT, file);
  for (const [line, idx] of text.split("\n").map((l, i) => [l, i])) {
    for (const [name, re] of PATTERNS) {
      const m = line.match(re);
      if (m && !ALLOWLIST.some((a) => a.test(line))) {
        console.error(`${rel}:${idx + 1}: possible ${name}: ${m[0].slice(0, 60)}`);
        hits++;
      }
    }
  }
}
if (hits > 0) {
  console.error(`\nsecret-scan FAILED: ${hits} finding(s). If a hit is a fixture, extend ALLOWLIST with justification.`);
  process.exit(1);
}
console.log("secret-scan clean");
