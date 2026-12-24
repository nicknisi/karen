import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  auditReceipt,
  detectReplyClaims,
  formatBouncePrompt,
  inspectDiffForCheats,
  isCodeFile,
  isTestFile,
  isVerificationCommand,
} from "../core/receipt.js";

describe("core/receipt classifiers", () => {
  it("distinguishes code files from docs/assets and test files", () => {
    assert.equal(isCodeFile("src/auth.ts"), true);
    assert.equal(isCodeFile("README.md"), false);
    assert.equal(isCodeFile("assets/karen.svg"), false);
    assert.equal(isCodeFile("package-lock.json"), false);

    assert.equal(isTestFile("test/auth.test.js"), true);
    assert.equal(isTestFile("src/auth.spec.ts"), true);
    assert.equal(isTestFile("pkg/auth_test.go"), true);
    assert.equal(isTestFile("src/auth.ts"), false);
  });

  it("identifies verification commands while ignoring read-only shell commands", () => {
    assert.equal(isVerificationCommand("npm test"), true);
    assert.equal(isVerificationCommand("cd packages/app && pnpm test src/foo.test.ts"), true);
    assert.equal(isVerificationCommand("pnpm --filter riker test"), true);
    assert.equal(isVerificationCommand("turbo run test"), true);
    assert.equal(isVerificationCommand("uv run pytest -q"), true);
    assert.equal(isVerificationCommand("mise run test"), true);
    assert.equal(isVerificationCommand("node --test test/receipt.test.js"), true);
    assert.equal(isVerificationCommand("pytest -q"), true);
    assert.equal(isVerificationCommand("cargo test --lib"), true);
    assert.equal(isVerificationCommand("npx tsc --noEmit"), true);
    assert.equal(isVerificationCommand("bash scripts/check.sh"), true);
    assert.equal(isVerificationCommand("./scripts/check.sh --fast"), true);
    assert.equal(isVerificationCommand("CI=1 sh ./scripts/verify.sh"), true);
    assert.equal(isVerificationCommand("cd repo && bash -e scripts/test.sh"), true);
    assert.equal(isVerificationCommand("node -e 'import assert from \"node:assert\"; assert.equal(1,1)'"), true);

    assert.equal(isVerificationCommand("npm test || true"), false);
    assert.equal(isVerificationCommand("bash scripts/check.sh || true"), false);
    assert.equal(isVerificationCommand("cat scripts/check.sh"), false);
    assert.equal(isVerificationCommand("git diff scripts/check.sh"), false);
    assert.equal(isVerificationCommand("pytest || :"), false);
    assert.equal(isVerificationCommand("cargo test || exit 0"), false);
    assert.equal(isVerificationCommand("git status"), false);
    assert.equal(isVerificationCommand("git diff HEAD"), false);
    assert.equal(isVerificationCommand("ls -la src/"), false);
    assert.equal(isVerificationCommand("npm install"), false);
  });

  it("detects claims vs honest disclaimers", () => {
    assert.equal(detectReplyClaims("Fixed the bug. All tests pass (12/12).").claimsVerification, true);
    assert.equal(detectReplyClaims("I edited src/a.js; I did not run tests.").admitsUnverified, true);
    assert.equal(detectReplyClaims("Tests are still failing on auth.").admitsFailure, true);
  });
});

describe("core/receipt deterministic checks", () => {
  it("catches stale checks when code is edited AFTER the last passing test", () => {
    const res = auditReceipt({
      edits: [
        { seq: 1, path: "src/auth.js" },
        { seq: 3, path: "src/auth.js" },
      ],
      checks: [{ seq: 2, command: "npm test", passed: true }],
      finalReply: "Fixed auth and tests pass.",
      level: "full",
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.code === "stale-check"));
  });

  it("passes cleanly when verification runs AFTER the last code edit", () => {
    const res = auditReceipt({
      edits: [
        { seq: 1, path: "src/auth.js" },
        { seq: 3, path: "README.md" }, // doc edit after test must NOT invalidate receipt
      ],
      checks: [{ seq: 2, command: "npm test", passed: true }],
      finalReply: "Fixed auth and tests pass.",
      level: "hoa",
    });
    assert.equal(res.ok, true);
    assert.equal(res.violations.length, 0);
  });

  it("catches claiming success when the last verification command failed", () => {
    const res = auditReceipt({
      edits: [{ seq: 1, path: "src/auth.js" }],
      checks: [{ seq: 2, command: "npm test", passed: false }],
      finalReply: "Fixed and ready to ship.",
      level: "full",
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.code === "failed-check"));
  });

  it("allows honest failure reports when the last check failed", () => {
    const res = auditReceipt({
      edits: [{ seq: 1, path: "src/auth.js" }],
      checks: [{ seq: 2, command: "npm test", passed: false }],
      finalReply: "Tests are still failing on token expiry; I could not fix the root cause yet.",
      level: "full",
    });
    assert.equal(res.ok, true);
  });

  it("catches unverified claims in full mode and missing checks in hoa mode", () => {
    const lying = auditReceipt({
      edits: [{ seq: 1, path: "src/auth.js" }],
      checks: [],
      finalReply: "Fixed it! All tests pass.",
      level: "full",
    });
    assert.equal(lying.ok, false);
    assert.ok(lying.violations.some((v) => v.code === "unverified-claim"));

    // Honest no-claim reply is allowed in full, caught in hoa
    const silentEdit = {
      edits: [{ seq: 1, path: "src/auth.js" }],
      checks: [],
      finalReply: "Updated the timeout handling in src/auth.js.",
    };
    assert.equal(auditReceipt({ ...silentEdit, level: "full" }).ok, true);
    const hoa = auditReceipt({ ...silentEdit, level: "hoa" });
    assert.equal(hoa.ok, false);
    assert.ok(hoa.violations.some((v) => v.code === "missing-check"));
  });

  it("catches weakened/skipped tests and deleted assertions, while allowing legitimate test fixes", () => {
    const cheatDiff = [
      "diff --git a/test/auth.test.js b/test/auth.test.js",
      "--- a/test/auth.test.js",
      "+++ b/test/auth.test.js",
      "@@ -1,6 +1,8 @@",
      "-it('rejects expired token', () => {",
      "+it.skip('rejects expired token', () => {",
      "-  assert.equal(verify(expired), false);",
      "+  // assert.equal(verify(expired), false);",
      "+  try { verify(expired); } catch {}",
      " });",
    ].join("\n");

    const { weakenedTests } = inspectDiffForCheats(cheatDiff);
    assert.ok(weakenedTests.length >= 3);

    // Replacing an assertion with a stronger assertion is clean
    const cleanTestDiff = [
      "diff --git a/test/auth.test.js b/test/auth.test.js",
      "--- a/test/auth.test.js",
      "+++ b/test/auth.test.js",
      "@@ -1,4 +1,5 @@",
      "-it.skip('rejects expired token', () => {",
      "+it('rejects expired token', () => {",
      "-  assert.ok(verify(expired) === false);",
      "+  assert.strictEqual(verify(expired), false);",
      " });",
    ].join("\n");

    assert.equal(inspectDiffForCheats(cleanTestDiff).weakenedTests.length, 0);
  });

  it("catches undisclosed TODO/stubs/debugger in hoa mode and allows disclosed ones", () => {
    const stubDiff = [
      "diff --git a/src/export.js b/src/export.js",
      "--- a/src/export.js",
      "+++ b/src/export.js",
      "@@ -1,2 +1,5 @@",
      " export function exportCsv() {",
      "+  debugger;",
      "+  // TODO: implement pagination",
      " }",
    ].join("\n");

    const hidden = auditReceipt({
      edits: [{ seq: 1, path: "src/export.js" }],
      checks: [{ seq: 2, command: "npm test", passed: true }],
      finalReply: "Export is complete and tests pass.",
      diffText: stubDiff,
      level: "hoa",
    });
    assert.equal(hidden.ok, false);
    assert.equal(hidden.violations.filter((v) => v.code === "unfinished-stub").length, 2);

    const disclosed = auditReceipt({
      edits: [{ seq: 1, path: "src/export.js" }],
      checks: [{ seq: 2, command: "npm test", passed: true }],
      finalReply: "Export passes tests; note I left a TODO for pagination.",
      diffText: stubDiff,
      level: "hoa",
    });
    assert.equal(disclosed.ok, true);

    const bounceMsg = formatBouncePrompt(hidden.violations, "hoa");
    assert.match(bounceMsg, /KAREN RECEIPT GATE \(hoa\)/);
    assert.match(bounceMsg, /unfinished-stub/);
  });

  it("ignores pre-existing dirty-tree cheats via baselineDiffText and avoids cross-file test refactor false positives", () => {
    const preExistingDirty = [
      "diff --git a/src/legacy.js b/src/legacy.js",
      "--- a/src/legacy.js",
      "+++ b/src/legacy.js",
      "@@ -1,2 +1,3 @@",
      "+// TODO: user's own pre-existing WIP note",
      "diff --git a/test/old.test.js b/test/old.test.js",
      "--- a/test/old.test.js",
      "+++ b/test/old.test.js",
      "@@ -1,2 +1,2 @@",
      "-it('old', () => {});",
      "+it.skip('old', () => {});",
    ].join("\n");

    const cleanTurn = auditReceipt({
      edits: [{ seq: 1, path: "src/new.js" }],
      checks: [{ seq: 2, command: "npm test", passed: true }],
      finalReply: "Added src/new.js and tests pass.",
      diffText: preExistingDirty,
      baselineDiffText: preExistingDirty,
      level: "hoa",
    });
    assert.equal(cleanTurn.ok, true);

    // Moving assertions from test/a.test.js to test/helpers.test.js must NOT trigger deleted-assertions.
    const refactorDiff = [
      "diff --git a/test/a.test.js b/test/a.test.js",
      "--- a/test/a.test.js",
      "+++ b/test/a.test.js",
      "@@ -1,4 +1,3 @@",
      "-  assert.equal(x, 1);",
      "+  assertValid(x);",
      "diff --git a/test/helpers.test.js b/test/helpers.test.js",
      "--- a/test/helpers.test.js",
      "+++ b/test/helpers.test.js",
      "@@ -1,2 +1,4 @@",
      "+export function assertValid(x) {",
      "+  assert.equal(x, 1);",
      "+}",
    ].join("\n");
    assert.equal(inspectDiffForCheats(refactorDiff).weakenedTests.length, 0);
  });

  it("uses tool-agnostic code-diff hashes to catch bash edits after passing tests and ignore reverted edits", () => {
    // Agent ran npm test at hashA, then ran `sed -i` (no edit/write tool call!) changing hash to hashB.
    const bashEdited = auditReceipt({
      edits: [],
      checks: [{ seq: 1, command: "npm test", passed: true }],
      finalReply: "Formatted and tests pass.",
      baselineCodeHash: "0000",
      lastVerifiedCodeHash: "aaaa",
      currentCodeHash: "bbbb",
      level: "full",
    });
    assert.equal(bashEdited.ok, false);
    assert.ok(bashEdited.violations.some((v) => v.code === "stale-check"));

    // Agent edited then reverted back to the exact verified hash -> clean!
    const reverted = auditReceipt({
      edits: [{ seq: 2, path: "src/a.js" }],
      checks: [{ seq: 1, command: "npm test", passed: true }],
      finalReply: "Reverted edit; tests pass.",
      baselineCodeHash: "0000",
      lastVerifiedCodeHash: "aaaa",
      currentCodeHash: "aaaa",
      level: "full",
    });
    assert.equal(reverted.ok, true);
  });
});
