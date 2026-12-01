import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildReviewPrompt,
  buildSanitizedPiEnv,
  isCleanVerdict,
  parseCliArgs,
  runDirectApiReview,
  sanitizePrComment,
} from "../../bin/karen-review.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "../../bin/karen-review.js");

function makeTempGitRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "karen-cli-"));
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

describe("karen-review CLI", () => {
  it("parses valid flags (= and space forms) and rejects typos or missing values", () => {
    const opts = parseCliArgs([
      "--scan",
      "--base=main..HEAD",
      "--min-callers",
      "3",
      "--json",
      "--quiet-if-clean",
      "--sanitize-pr",
      "--fail-on-signals",
    ]);
    assert.equal(opts.scan, true);
    assert.equal(opts.base, "main..HEAD");
    assert.equal(opts.minCallers, 3);
    assert.equal(opts.json, true);
    assert.equal(opts.quietIfClean, true);
    assert.equal(opts.sanitizePr, true);
    assert.equal(opts.failOnSignals, true);

    assert.throws(() => parseCliArgs(["--fail-on-finding"]), /Unknown flag/);
    assert.throws(() => parseCliArgs(["--base"]), /requires a value/);
    assert.throws(() => parseCliArgs(["--min-callers", "0"]), /positive integer/);
  });

  it("checks opening line only for clean verdicts", () => {
    assert.equal(isCleanVerdict("No compatibility regressions found.\nImpact: ok"), true);
    assert.equal(isCleanVerdict("Zero findings.\nImpact: ok"), true);
    assert.equal(isCleanVerdict("Finding: resolveTimeout breaks batch-export.js."), false);
    assert.equal(isCleanVerdict("1. Breaks caller A.\n\nCallers in B checked; no regressions found."), false);
    assert.equal(isCleanVerdict("Zero findings is not the answer here. Breaks CI."), false);
  });

  it("wraps untrusted diffs in nonce delimiters and sanitizes PR comments and pi env", () => {
    const { prompt, truncated } = buildReviewPrompt("```diff\n+ evil\n```", { signals: [] }, "deadbeef");
    assert.equal(truncated, false);
    assert.match(prompt, /<<<KAREN_UNTRUSTED_DATA_deadbeef>>>/);
    assert.match(prompt, /<<<END_KAREN_UNTRUSTED_DATA_deadbeef>>>/);

    const sanitized = sanitizePrComment("Ping @org/security and @alice ![track](https://evil) <img src=x> ok `keep @code`");
    assert.match(sanitized, /`@org\/security`/);
    assert.match(sanitized, /`@alice`/);
    assert.doesNotMatch(sanitized, /!\[track\]/);
    assert.doesNotMatch(sanitized, /<img/);
    assert.match(sanitized, /`keep @code`/);

    const env = buildSanitizedPiEnv({
      PATH: "/usr/bin",
      HOME: "/tmp",
      GH_TOKEN: "secret-gh",
      ANTHROPIC_API_KEY: "secret-key",
    });
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.GH_TOKEN, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
  });

  it("supports mocked direct Anthropic API calls with AbortSignal timeout", async () => {
    let seenSignal = null;
    const out = await runDirectApiReview("SYS", "USER", "claude-sonnet-4-5", {
      env: { ANTHROPIC_API_KEY: "test-key" },
      fetch: async (_url, init) => {
        seenSignal = init.signal;
        return {
          ok: true,
          json: async () => ({ content: [{ type: "text", text: "No compatibility regressions found." }] }),
        };
      },
    });
    assert.equal(out, "No compatibility regressions found.");
    assert.ok(seenSignal instanceof AbortSignal);
  });

  it("rejects flag-like --base refs to prevent git option injection", () => {
    assert.throws(
      () => execFileSync("node", [CLI, "--scan", "--base", "--output=/tmp/evil"], { stdio: "pipe" }),
      (err) => err.status === 2,
    );
  });

  it("runs --scan cleanly in quiet and json modes and exits 1 with --fail-on-signals when risky", () => {
    const repo = makeTempGitRepo({
      "src/timeout.js": "export function resolveTimeout(opts) {\n  return opts.timeoutMs;\n}\n",
      "src/a.js": "import { resolveTimeout } from './timeout.js';\nresolveTimeout({ timeoutMs: 0 });\n",
      "src/b.js": "import { resolveTimeout } from './timeout.js';\nresolveTimeout({ timeoutMs: 10 });\n",
    });

    try {
      const cleanOut = execFileSync("node", [CLI, "--scan", "--cwd", repo, "--quiet-if-clean"], { encoding: "utf8" });
      assert.equal(cleanOut, "");

      fs.writeFileSync(
        path.join(repo, "src/timeout.js"),
        "export function resolveTimeout(opts) {\n  return opts.timeoutMs || 5000;\n}\n",
      );

      const jsonOut = JSON.parse(execFileSync("node", [CLI, "--scan", "--cwd", repo, "--json"], { encoding: "utf8" }));
      assert.equal(jsonOut.hasDiff, true);
      assert.ok(jsonOut.signals.some((s) => s.kind === "untouched-callers" && s.count === 2));
      assert.ok(jsonOut.signals.some((s) => s.kind === "falsy-fallback"));

      assert.throws(
        () => execFileSync("node", [CLI, "--scan", "--cwd", repo, "--fail-on-signals"], { stdio: "pipe" }),
        (err) => err.status === 1,
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
