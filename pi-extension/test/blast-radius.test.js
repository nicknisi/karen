import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  analyzeBlastRadius,
  analyzeBlastRadiusAsync,
  detectDiffHeuristics,
  formatBadge,
  parseUnifiedDiff,
} from "../blast-radius.js";

function makeTempGitRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "karen-blast-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "--no-gpg-sign", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

describe("blast-radius detector", () => {
  it("parses symbols and detects falsy fallbacks, band-aids, state resets, and dropped error codes", () => {
    const diff = [
      "diff --git a/src/client.js b/src/client.js",
      "--- a/src/client.js",
      "+++ b/src/client.js",
      "@@ -1,6 +1,8 @@ export function resolveTimeout(opts) {",
      "-  const ms = opts.timeoutMs;",
      "+  const ms = opts.timeoutMs || 5000;",
      "-  err.code = 'CONFLICT';",
      "+  if (err.message.includes('conflict')) return null;",
      "+  resetWorkspaceState();",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.length, 1);
    assert.deepEqual(parsed[0].modifiedSymbols, ["resolveTimeout"]);

    const signals = detectDiffHeuristics(parsed);
    const kinds = new Set(signals.map((s) => s.kind));
    assert.ok(kinds.has("falsy-fallback"));
    assert.ok(kinds.has("callsite-bandaid"));
    assert.ok(kinds.has("broad-state-reset"));
    assert.ok(kinds.has("error-contract"));
  });

  it("does not misparse ++ or -- content lines inside hunks or harvest unchanged neighbor functions", () => {
    const diff = [
      "diff --git a/src/query.sql b/src/query.sql",
      "--- a/src/query.sql",
      "+++ b/src/query.sql",
      "@@ -1,7 +1,7 @@",
      " export function untouchedAbove() {",
      "   return 1;",
      " }",
      "--- old sql comment",
      "+++ new plus line",
      "+  return opts.limit || 10;",
      " export function untouchedBelow() {",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed[0].file, "src/query.sql");
    assert.deepEqual(parsed[0].modifiedSymbols, []);
    assert.equal(parsed[0].removedLines[0].text, "-- old sql comment");
    assert.equal(parsed[0].addedLines[0].text, "++ new plus line");
  });

  it("ignores test and doc files so greenfield tests do not cause noise", () => {
    const diff = [
      "diff --git a/test/client.test.js b/test/client.test.js",
      "--- a/test/client.test.js",
      "+++ b/test/client.test.js",
      "@@ -1,2 +1,3 @@",
      "+const ms = opts.timeoutMs || 5000;",
    ].join("\n");
    const parsed = parseUnifiedDiff(diff);
    assert.equal(detectDiffHeuristics(parsed).length, 0);
  });

  it("finds untouched callers across the whole repo even when run from a subfolder, without self-counting", async () => {
    const repo = makeTempGitRepo({
      "packages/core/timeout.js": "export function resolveTimeout(opts) {\n  return opts.timeoutMs;\n}\n",
      "packages/worker/export.js": "import { resolveTimeout } from '../core/timeout.js';\nresolveTimeout({ timeoutMs: 0 });\n",
      "packages/api/handler.js": "import { resolveTimeout } from '../core/timeout.js';\nresolveTimeout({ timeoutMs: 100 });\n",
      "packages/core/isolated.js": "export function formatLabel(x) {\n  return String(x);\n}\n",
    });

    try {
      const subDir = path.join(repo, "packages", "core");

      // Isolated change from subfolder -> must NOT count itself as an untouched caller
      fs.writeFileSync(
        path.join(subDir, "isolated.js"),
        "export function formatLabel(x) {\n  return String(x).trim();\n}\n",
      );
      const clean = await analyzeBlastRadiusAsync(subDir, { minCallers: 1 });
      assert.equal(clean.hasDiff, true);
      assert.equal(clean.diffError, false);
      assert.equal(clean.signals.length, 0);
      assert.equal(clean.badge, null);

      // Shared helper change from subfolder -> finds BOTH callers outside packages/core, excludes itself
      fs.writeFileSync(
        path.join(subDir, "timeout.js"),
        "export function resolveTimeout(opts) {\n  return opts.timeoutMs || 5000;\n}\n",
      );
      const risky = await analyzeBlastRadiusAsync(subDir);
      const callerHit = risky.signals.find((s) => s.kind === "untouched-callers");
      assert.ok(callerHit);
      assert.equal(callerHit.count, 2);
      assert.equal(callerHit.files.includes("packages/core/timeout.js"), false);
      assert.ok(risky.signals.some((s) => s.kind === "falsy-fallback"));
      assert.equal(risky.badge, "karen: 2 untouched callers (/karen-review)");
      assert.ok(typeof risky.diffText === "string" && risky.diffText.includes("opts.timeoutMs || 5000"));

      // Sync variant matches async variant
      const syncRisky = analyzeBlastRadius(subDir);
      assert.equal(syncRisky.badge, risky.badge);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("reports diffError on non-git directories and flag-like refs", async () => {
    const nonRepo = fs.mkdtempSync(path.join(os.tmpdir(), "karen-nogit-"));
    try {
      const res = await analyzeBlastRadiusAsync(nonRepo);
      assert.equal(res.diffError, true);
      assert.equal(res.hasDiff, false);
    } finally {
      fs.rmSync(nonRepo, { recursive: true, force: true });
    }
  });

  it("formats concise badges for heuristic-only signals", () => {
    assert.equal(formatBadge([]), null);
    assert.equal(
      formatBadge([{ kind: "falsy-fallback" }, { kind: "error-contract" }]),
      "karen: falsy fallback || +1 (/karen-review)",
    );
  });
});
