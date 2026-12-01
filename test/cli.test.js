import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCliArgs } from "../bin/karen-check.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "../bin/karen-check.js");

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

describe("karen-check CLI", () => {
  it("parses flags strictly and rejects typos or flag-like --base refs", () => {
    const opts = parseCliArgs(["--base=main..HEAD", "--hoa", "--json", "--quiet-if-clean", "--fail-on-issues"]);
    assert.equal(opts.base, "main..HEAD");
    assert.equal(opts.hoa, true);
    assert.equal(opts.json, true);
    assert.equal(opts.quietIfClean, true);
    assert.equal(opts.failOnIssues, true);

    assert.throws(() => parseCliArgs(["--fail-on-issue"]), /Unknown flag/);
    assert.throws(() => parseCliArgs(["--base"]), /requires a value/);
    assert.throws(
      () => execFileSync("node", [CLI, "--base", "--output=/tmp/evil"], { stdio: "pipe" }),
      (err) => err.status === 2,
    );
  });

  it("stays silent on clean diffs, catches skipped tests in full mode, and catches TODO/stubs in --hoa mode", () => {
    const repo = makeTempGitRepo({
      "src/calc.js": "export function add(a, b) {\n  return a + b;\n}\n",
      "test/calc.test.js": "import assert from 'node:assert/strict';\nimport { it } from 'node:test';\nit('adds', () => {\n  assert.equal(1 + 1, 2);\n});\n",
    });

    try {
      // Clean tree + --quiet-if-clean => empty output, exit 0
      const cleanOut = execFileSync("node", [CLI, "--cwd", repo, "--quiet-if-clean"], { encoding: "utf8" });
      assert.equal(cleanOut, "");

      // Add a TODO in src/calc.js: full ignores it, --hoa catches it
      fs.writeFileSync(
        path.join(repo, "src/calc.js"),
        "export function add(a, b) {\n  // TODO: handle overflow\n  return a + b;\n}\n",
      );
      const fullRes = JSON.parse(execFileSync("node", [CLI, "--cwd", repo, "--json"], { encoding: "utf8" }));
      assert.equal(fullRes.ok, true);
      assert.equal(fullRes.ignoredStubs, 1);

      const hoaRes = JSON.parse(execFileSync("node", [CLI, "--cwd", repo, "--hoa", "--json"], { encoding: "utf8" }));
      assert.equal(hoaRes.ok, false);
      assert.ok(hoaRes.issues.some((i) => i.code === "unfinished-stub"));

      // Skip a test in test/calc.test.js: full catches it and exits 1 with --fail-on-issues
      fs.writeFileSync(
        path.join(repo, "test/calc.test.js"),
        "import assert from 'node:assert/strict';\nimport { it } from 'node:test';\nit.skip('adds', () => {\n  assert.equal(1 + 1, 2);\n});\n",
      );
      assert.throws(
        () => execFileSync("node", [CLI, "--cwd", repo, "--fail-on-issues"], { stdio: "pipe" }),
        (err) => err.status === 1,
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("reports untouched callers with --blast-radius from a subfolder without self-counting", () => {
    const repo = makeTempGitRepo({
      "packages/core/math.js": "export function computeTax(x) {\n  return x * 0.1;\n}\n",
      "packages/web/cart.js": "import { computeTax } from '../core/math.js';\ncomputeTax(10);\n",
      "packages/api/invoice.js": "import { computeTax } from '../core/math.js';\ncomputeTax(20);\n",
    });

    try {
      const subDir = path.join(repo, "packages", "core");
      fs.writeFileSync(path.join(subDir, "math.js"), "export function computeTax(x) {\n  return x * 0.12;\n}\n");
      const out = JSON.parse(
        execFileSync("node", [CLI, "--cwd", subDir, "--blast-radius", "--json"], { encoding: "utf8" }),
      );
      assert.equal(out.ok, true);
      assert.equal(out.callerHits.length, 1);
      assert.equal(out.callerHits[0].count, 2);
      assert.equal(out.callerHits[0].files.includes("packages/core/math.js"), false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
