#!/usr/bin/env node
// karen-check: 100% deterministic, zero-LLM receipt + blast-radius check for git diffs.
// Catches weakened/skipped tests, deleted assertions, (with --hoa) newly added TODO/stubs,
// and (with --blast-radius) untouched callers of modified shared symbols. Zero API keys required.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeBlastRadius } from "../core/blast-radius.js";
import { getDiffText } from "../core/git.js";
import { inspectDiffForCheats } from "../core/receipt.js";

export function parseCliArgs(argv) {
  const opts = {
    base: null,
    cwd: process.cwd(),
    hoa: false,
    blastRadius: false,
    minCallers: 2,
    json: false,
    quietIfClean: false,
    failOnIssues: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    const eqIdx = raw.indexOf("=");
    const flag = eqIdx > 0 ? raw.slice(0, eqIdx) : raw;
    const inlineVal = eqIdx > 0 ? raw.slice(eqIdx + 1) : null;

    const takeValue = () => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length) throw new Error(`Flag ${flag} requires a value`);
      i += 1;
      return argv[i];
    };

    if (flag === "--hoa" && inlineVal === null) opts.hoa = true;
    else if (flag === "--blast-radius" && inlineVal === null) opts.blastRadius = true;
    else if (flag === "--json" && inlineVal === null) opts.json = true;
    else if (flag === "--quiet-if-clean" && inlineVal === null) opts.quietIfClean = true;
    else if (flag === "--fail-on-issues" && inlineVal === null) opts.failOnIssues = true;
    else if ((flag === "-h" || flag === "--help") && inlineVal === null) opts.help = true;
    else if (flag === "--base") opts.base = takeValue();
    else if (flag === "--cwd") opts.cwd = path.resolve(takeValue());
    else if (flag === "--min-callers") {
      const n = Number(takeValue());
      if (!Number.isInteger(n) || n < 1) throw new Error("--min-callers must be a positive integer");
      opts.minCallers = n;
    } else {
      throw new Error(`Unknown flag: ${raw}`);
    }
  }
  return opts;
}

function usage() {
  return `karen-check - deterministic zero-LLM receipt + blast-radius check for git diffs

Usage:
  karen-check [--base <ref>] [--hoa] [--blast-radius] [--quiet-if-clean] [--fail-on-issues] [--json]

Options:
  --base <ref>       Git diff range (e.g. origin/main...HEAD or HEAD~1)
  --cwd <dir>        Repository directory (default: current directory)
  --hoa              Also flag newly added TODO/FIXME/stubs and leftover debug statements
  --blast-radius     Also list untouched callers of modified shared symbols across the repo
  --min-callers <n>  Minimum untouched callers for --blast-radius (default: 2)
  --quiet-if-clean   Print nothing and exit 0 when zero receipt issues are found
  --fail-on-issues   Exit 1 when any receipt issue is found
  --json             Emit structured JSON output
  -h, --help         Show this help
`;
}

export function runCli(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }

  if (opts.base && opts.base.trim().startsWith("-")) {
    throw new Error(`Invalid --base ref "${opts.base}": git refs cannot start with '-'`);
  }

  const diffText = getDiffText(opts.cwd, opts.base);
  if (diffText === null) {
    throw new Error(
      opts.base
        ? `Failed to compute git diff for --base "${opts.base}"`
        : "Failed to compute git diff (not a git repo or git error)",
    );
  }

  if (!diffText.trim()) {
    if (opts.json) process.stdout.write(`${JSON.stringify({ hasDiff: false, ok: true, issues: [], callerHits: [] })}\n`);
    else if (!opts.quietIfClean) process.stdout.write("Karen receipt check: no diff.\n");
    return 0;
  }

  const { weakenedTests, unfinishedStubs } = inspectDiffForCheats(diffText);
  const issues = opts.hoa ? [...weakenedTests, ...unfinishedStubs] : weakenedTests;
  const blast = opts.blastRadius
    ? analyzeBlastRadius(opts.cwd, { diffText, minCallers: opts.minCallers })
    : { callerHits: [] };
  const ok = issues.length === 0;

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          hasDiff: true,
          ok,
          level: opts.hoa ? "hoa" : "full",
          issues,
          callerHits: blast.callerHits,
          ignoredStubs: opts.hoa ? 0 : unfinishedStubs.length,
        },
        null,
        2,
      )}\n`,
    );
  } else if (ok && !blast.callerHits.length) {
    if (!opts.quietIfClean) {
      process.stdout.write("Karen receipt check: clean diff, zero weakened tests.\n");
    }
  } else {
    const lines = [];
    if (issues.length) {
      lines.push(`Karen receipt check found ${issues.length} issue(s):`, "");
      for (const item of issues) {
        lines.push(`- \`[${item.code}]\` ${item.summary}`);
      }
    }
    if (blast.callerHits.length) {
      if (lines.length) lines.push("");
      lines.push("Untouched callers of modified symbols:");
      for (const hit of blast.callerHits) {
        lines.push(`- ${hit.summary} (${hit.files.join(", ")})`);
      }
    }
    if (lines.length) process.stdout.write(`${lines.join("\n")}\n`);
  }

  return opts.failOnIssues && !ok ? 1 : 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    process.exit(runCli());
  } catch (err) {
    process.stderr.write(`karen-check error: ${err.message}\n`);
    process.exit(2);
  }
}
