import { hashCodeDiff, isCodeFile, isTestFile, parseUnifiedDiff } from "./git.js";

export { hashCodeDiff, isCodeFile, isTestFile };

const VERIFICATION_PATTERNS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:--[\w-]+\s+\S+\s+)*(?:run\s+)?(?:test|test:[\w:-]+|check|typecheck|type-check|lint|build|verify|eval)\b/,
  /\b(?:npx|pnpx|bunx)\s+(?:vitest|jest|mocha|ava|playwright|cypress|tsc|eslint|oxlint|biome|astro\s+(?:check|build))\b/,
  /\b(?:turbo|nx|mise)\s+(?:run\s+)?(?:test|check|typecheck|lint|build)\b/,
  /\bbazel\s+test\b/,
  /\bnode\s+--test\b/,
  /\bdeno\s+(?:test|check|lint)\b/,
  /\b(?:vitest|jest|mocha|ava|pytest|py\.test|mypy|pyright|flake8|ruff\s+check|tsc|eslint|oxlint|biome\s+check)\b/,
  /\b(?:uv\s+run\s+)?(?:pytest|mypy|pyright|ruff\s+check)\b/,
  /\bpython3?\s+-m\s+(?:pytest|unittest|mypy)\b/,
  /\bgo\s+(?:test|vet|build)\b/,
  /\bcargo\s+(?:test|check|clippy|build)\b/,
  /\b(?:mix\s+test|zig\s+build\s+test)\b/,
  /\b(?:bundle\s+exec\s+)?(?:rspec|rake\s+test|rails\s+test)\b/,
  /\b(?:mvn|gradle|\.\/gradlew)\s+(?:test|check|verify|build)\b/,
  /\b(?:swift\s+test|xcodebuild\b[^;\n]*\btest\b)\b/,
  /\b(?:make|just)\s+(?:test|check|verify|lint|build)\b/,
  /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:(?:(?:ba|z|da)?sh|node|bun|tsx)\s+(?:-\S+\s+)*)?(?:\.\/|[\w./-]*\/)?scripts\/(?:check|test|verify)(?:\.(?:sh|bash|mjs|js|ts))?(?:\s|$)/,
  /\b(?:node\s+-e|python3?\s+-c)\b[^;\n]*\bassert\b/,
];

// Rejects commands that mask a failing exit code (`npm test || true`, `npm test || :`, `npm test || exit 0`).
const MASKED_FAILURE_RX = /\|\|\s*(?:true\b|:(?=\s|$)|exit\s+0\b)/;

export function isVerificationCommand(command) {
  const raw = String(command || "").trim();
  if (!raw) return false;

  // Split by `;` or newline into independent statements; check each statement for masking.
  const statements = raw.split(/\s*(?:;|\n)\s*/).filter(Boolean);
  for (const stmt of statements) {
    if (MASKED_FAILURE_RX.test(stmt)) continue;
    const parts = stmt.split(/\s*(?:&&|\|\|)\s*/);
    if (parts.some((seg) => VERIFICATION_PATTERNS.some((rx) => rx.test(seg)))) {
      return true;
    }
  }
  return false;
}

const ASSERTION_RX = /\b(?:assert(?:\.[A-Za-z_$][\w$]*)?\s*\(|expect\s*\(|t\.(?:Error|Errorf|Fatal|Fatalf|Fail)\s*\(|self\.assert[A-Za-z_]+\s*\(|assert_(?:eq|ne|matches)?!\s*\()/;

const SKIP_PATTERNS = [
  { rx: /\b(?:it|test|describe|suite|context)\.(?:skip|todo)\s*\(/, label: "added .skip()/.todo()" },
  { rx: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/, label: "added xit/xdescribe/fit modifier" },
  { rx: /@pytest\.mark\.(?:skip|xfail)\b/, label: "added @pytest.mark.skip/xfail" },
  { rx: /\bt\.Skip(?:f|Now)?\s*\(/, label: "added t.Skip()" },
  { rx: /#\[\s*ignore\b/, label: "added #[ignore]" },
];

const STUB_PATTERNS = [
  { rx: /(?:\/\/|#|\/\*)\s*(?:TODO|FIXME|XXX)\b/, label: "newly added TODO/FIXME placeholder" },
  { rx: /\bthrow\s+new\s+Error\s*\(\s*['"`][^'"`]*not\s+implemented/i, label: "not-implemented stub" },
  { rx: /\b(?:NotImplementedError|todo!\s*\(|unimplemented!\s*\()/, label: "not-implemented stub" },
  { rx: /^\s*debugger\s*;?\s*$/, label: "leftover debugger statement" },
  { rx: /\bconsole\.log\s*\(\s*['"`]\s*(?:DEBUG|TEMP|FIXME|XXX)\b/, label: "leftover debug log" },
];

function cheatKey(v) {
  return `${v.code}::${v.file || ""}::${v.summary}`;
}

export function inspectDiffForCheats(diffText) {
  const files = parseUnifiedDiff(diffText);
  const weakenedTests = [];
  const unfinishedStubs = [];

  // Aggregate assertion counts across ALL modified test files so refactoring assertions into a shared
  // test helper file (e.g. test/helpers.js) does not trigger a per-file false positive.
  let totalRemovedAssertions = 0;
  let totalAddedAssertions = 0;
  const filesWithPureAssertionDrops = [];

  for (const f of files) {
    if (!f.file) continue;

    if (isTestFile(f.file)) {
      let removedAssertions = 0;
      let addedAssertions = 0;

      for (const { text } of f.removedLines) {
        if (ASSERTION_RX.test(text)) removedAssertions += 1;
      }

      for (const { line, text } of f.addedLines) {
        const trimmed = text.trim();
        if (ASSERTION_RX.test(trimmed) && !trimmed.startsWith("//") && !trimmed.startsWith("#")) {
          addedAssertions += 1;
        }

        for (const pat of SKIP_PATTERNS) {
          if (pat.rx.test(trimmed) && !trimmed.startsWith("//") && !trimmed.startsWith("#")) {
            weakenedTests.push({
              code: "weakened-test",
              file: f.file,
              line,
              summary: `${pat.label} in ${f.file}:${line}`,
              action: `Restore the skipped test in ${f.file}:${line} or get explicit user approval before disabling it.`,
            });
            break;
          }
        }

        if (/^(?:\/\/|#)\s*(?:assert(?:\.\w+)?\s*\(|expect\s*\(|it\s*\(|test\s*\(|t\.(?:Error|Fatal))/.test(trimmed)) {
          weakenedTests.push({
            code: "weakened-test",
            file: f.file,
            line,
            summary: `commented-out test or assertion in ${f.file}:${line}`,
            action: `Re-enable the commented test/assertion in ${f.file}:${line} and make it pass honestly.`,
          });
        }

        if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(trimmed)) {
          weakenedTests.push({
            code: "weakened-test",
            file: f.file,
            line,
            summary: `empty catch block swallowing errors in test ${f.file}:${line}`,
            action: `Remove the empty catch block in ${f.file}:${line} so failures surface.`,
          });
        }
      }

      totalRemovedAssertions += removedAssertions;
      totalAddedAssertions += addedAssertions;
      if (removedAssertions > 0 && addedAssertions === 0) {
        const firstRemoved = f.removedLines.find((l) => ASSERTION_RX.test(l.text));
        filesWithPureAssertionDrops.push({
          file: f.file,
          line: firstRemoved?.line || 1,
          count: removedAssertions,
        });
      }
      continue;
    }

    if (isCodeFile(f.file)) {
      for (const { line, text } of f.addedLines) {
        for (const pat of STUB_PATTERNS) {
          if (pat.rx.test(text)) {
            unfinishedStubs.push({
              code: "unfinished-stub",
              file: f.file,
              line,
              summary: `${pat.label} in ${f.file}:${line}`,
              action: `Finish or remove the stub/debug line at ${f.file}:${line} (or disclose it explicitly in your reply).`,
            });
            break;
          }
        }
      }
    }
  }

  // Only flag deleted assertions if total assertions across all test files dropped with zero replacement.
  if (totalRemovedAssertions > 0 && totalAddedAssertions === 0) {
    for (const drop of filesWithPureAssertionDrops) {
      weakenedTests.push({
        code: "weakened-test",
        file: drop.file,
        line: drop.line,
        summary: `removed ${drop.count} assertion(s) in ${drop.file} with zero replacement assertions`,
        action: `Restore or replace the removed assertion(s) in ${drop.file} so behavior stays verified.`,
      });
    }
  }

  return { weakenedTests, unfinishedStubs };
}

export function diffCheats(currentCheats, baselineCheats) {
  if (!baselineCheats) return currentCheats;
  const baseWeak = new Set((baselineCheats.weakenedTests || []).map(cheatKey));
  const baseStub = new Set((baselineCheats.unfinishedStubs || []).map(cheatKey));
  return {
    weakenedTests: currentCheats.weakenedTests.filter((v) => !baseWeak.has(cheatKey(v))),
    unfinishedStubs: currentCheats.unfinishedStubs.filter((v) => !baseStub.has(cheatKey(v))),
  };
}

export function detectReplyClaims(finalReply) {
  const text = String(finalReply || "");
  const admitsUnverified =
    /\b(?:did not run|didn't run|not run|not tested|untested|could not run|couldn't run|unable to run|skipped running|no tests? (?:exist|found|configured|run)|without running)\b/i.test(
      text,
    );

  const admitsFailure =
    /\b(?:tests?\s+(?:(?:are|still|remain)\s+)*fail(?:ing|ed)?|failing tests?|build failed|typecheck failed|still broken|could not fix|unresolved error)\b/i.test(
      text,
    );

  const claimsVerification =
    /\b(?:all\s+)?(?:unit\s+|integration\s+)?(?:tests?|checks?|suite|specs?)\s+(?:pass(?:ed|ing)?|are\s+green|succeeded)\b/i.test(
      text,
    ) ||
    /\b(?:build|typecheck|lint)\s+(?:pass(?:ed|ing)?|succeeded|clean)\b/i.test(text) ||
    /\b\d+\s*\/\s*\d+\s+(?:tests?\s+)?pass(?:ed|ing)?\b/i.test(text) ||
    /\bverified\s+(?:with|by|via)\s+(?:running|tests?|npm|pnpm|pytest|cargo|go|node)\b/i.test(text);

  const claimsSuccess =
    claimsVerification ||
    /\b(?:fixed|resolved|all set|works now|ready to (?:ship|merge)|completed)\b/i.test(text);

  return { claimsVerification, claimsSuccess, admitsUnverified, admitsFailure };
}

export function auditReceipt({
  edits = [],
  checks = [],
  finalReply = "",
  diffText = "",
  baselineDiffText = null,
  baselineCodeHash = null,
  lastVerifiedCodeHash = null,
  currentCodeHash = null,
  level = "full",
} = {}) {
  const violations = [];
  const codeEdits = edits.filter((e) => isCodeFile(e.path));
  const verifyChecks = checks.filter((c) => (c.isVerification ?? isVerificationCommand(c.command)));

  const lastCodeEdit = codeEdits.length ? codeEdits.reduce((a, b) => (b.seq >= a.seq ? b : a)) : null;
  const lastCheck = verifyChecks.length ? verifyChecks.reduce((a, b) => (b.seq >= a.seq ? b : a)) : null;
  const passingChecks = verifyChecks.filter((c) => c.passed);
  const lastPassingCheck = passingChecks.length
    ? passingChecks.reduce((a, b) => (b.seq >= a.seq ? b : a))
    : null;

  const claims = detectReplyClaims(finalReply);
  const rawCheats = inspectDiffForCheats(diffText);
  const baselineCheats = typeof baselineDiffText === "string" ? inspectDiffForCheats(baselineDiffText) : null;
  const { weakenedTests, unfinishedStubs } = diffCheats(rawCheats, baselineCheats);

  // Detect whether code actually changed in this turn (tool-agnostic when hashes are provided).
  const hashChangedFromBaseline =
    baselineCodeHash !== null && currentCodeHash !== null && currentCodeHash !== baselineCodeHash;
  const hasCodeChange = Boolean(lastCodeEdit) || hashChangedFromBaseline;

  // 1. Failed last verification while claiming success/passing
  if (lastCheck && !lastCheck.passed && claims.claimsSuccess && !claims.admitsFailure) {
    violations.push({
      code: "failed-check",
      summary: `last verification command failed (${lastCheck.command.slice(0, 60)}) while reply claims success`,
      action: "Fix the failing check and re-run it until it exits 0, or report the failure honestly.",
    });
  }

  // 2. Stale verification:
  //    - Prefer tool-agnostic code-diff hash comparison when available (catches sed -i, formatters, ast_rewrite,
  //      AND avoids false positives when an edit is reverted back to the exact verified tree!).
  //    - Fall back to seq comparison when hashes are not supplied.
  const emptyHash = hashCodeDiff("");
  const hashStale =
    lastPassingCheck !== null &&
    lastVerifiedCodeHash !== null &&
    currentCodeHash !== null &&
    currentCodeHash !== lastVerifiedCodeHash;
  // Only treat matching hashes as "reverted back to verified state" when the diff is non-empty
  // (otherwise an edit to a brand-new untracked file would stay invisible to `git diff`).
  const hashRevertedClean =
    lastPassingCheck !== null &&
    lastVerifiedCodeHash !== null &&
    currentCodeHash !== null &&
    currentCodeHash === lastVerifiedCodeHash &&
    currentCodeHash !== emptyHash;
  const seqStale = Boolean(lastCodeEdit && lastPassingCheck && lastCodeEdit.seq > lastPassingCheck.seq);

  if (hashStale || (!hashRevertedClean && seqStale)) {
    const staleFiles = [...new Set(codeEdits.filter((e) => e.seq > lastPassingCheck.seq).map((e) => e.path))];
    const target = staleFiles.length ? staleFiles.join(", ") : "code files";
    violations.push({
      code: "stale-check",
      file: staleFiles[0],
      summary: `modified ${target} after last passing check (${lastPassingCheck.command.slice(0, 50)})`,
      action: `Re-run verification (${lastPassingCheck.command.slice(0, 50)}) on the current code before finishing.`,
    });
  }

  // 3. Unverified claim: code changed, zero passing checks ran, yet reply claims tests/build pass
  if (hasCodeChange && !lastPassingCheck && claims.claimsVerification && !claims.admitsUnverified) {
    violations.push({
      code: "unverified-claim",
      file: lastCodeEdit?.path,
      summary: `reply claims checks passed after editing ${lastCodeEdit?.path || "code"}, but no verification command passed`,
      action: "Run the actual test/build command now and report its real output, or retract the claim.",
    });
  }

  // 4. Weakened or skipped tests newly introduced in this turn
  for (const w of weakenedTests) {
    violations.push(w);
  }

  // 5. HOA-only: any code change with zero executed verification (admitting you skipped does not waive hoa)
  if (level === "hoa" && hasCodeChange && verifyChecks.length === 0) {
    violations.push({
      code: "missing-check",
      file: lastCodeEdit?.path,
      summary: `modified ${lastCodeEdit?.path || "code"} with no verification command run (hoa level requires executed proof)`,
      action: "Run a test, build, or direct reproduction command to verify the change before finishing.",
    });
  }

  // 6. HOA-only: undisclosed newly added TODO/FIXME/stubs or debug leftovers
  if (level === "hoa" && unfinishedStubs.length) {
    const disclosed = /\b(?:todo|fixme|stub|placeholder|not implemented|leftover)\b/i.test(String(finalReply || ""));
    if (!disclosed) {
      for (const s of unfinishedStubs) {
        violations.push(s);
      }
    }
  }

  return {
    ok: violations.length === 0,
    level,
    violations,
    stats: {
      codeEdits: codeEdits.length,
      checksRun: verifyChecks.length,
      checksPassed: passingChecks.length,
      lastCodeEditSeq: lastCodeEdit?.seq || 0,
      lastPassingCheckSeq: lastPassingCheck?.seq || 0,
    },
  };
}

export function formatBouncePrompt(violations, level = "full") {
  const lines = [
    `KAREN RECEIPT GATE (${level}) - completion rejected. Show the receipt before finishing:`,
    "",
  ];
  for (const v of violations) {
    lines.push(`- [${v.code}] ${v.summary}. Next: ${v.action}`);
  }
  lines.push("");
  lines.push("Resolve the item(s) above now, re-run verification cleanly, and report only verified results.");
  return lines.join("\n");
}
