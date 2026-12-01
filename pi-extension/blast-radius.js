import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 1500;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_SYMBOLS_TO_GREP = 8;

const SKIP_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "throw",
  "function",
  "class",
  "const",
  "let",
  "var",
  "export",
  "default",
  "async",
  "await",
  "constructor",
  "render",
  "main",
  "init",
  "test",
  "describe",
  "it",
  "expect",
]);

export function isTestOrDocFile(filePath) {
  const p = String(filePath || "").toLowerCase();
  return (
    /(^|\/)(test|tests|__tests__|spec|specs|docs|evals)\//.test(p) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(p) ||
    /\.(md|mdx|txt|rst|json|lock|svg|png|jpg|webp|css)$/.test(p) ||
    /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(p)
  );
}

function extractSymbolFromText(text) {
  const patterns = [
    /\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]{2,})/,
    /\bexport\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]{2,})/,
    /\b(?:async\s+)?function\s+([A-Za-z_$][\w$]{2,})\s*\(/,
    /\bdef\s+([A-Za-z_][\w]{2,})\s*\(/,
    /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]{2,})\s*\(/,
    /\bclass\s+([A-Za-z_$][\w$]{2,})\b/,
  ];
  for (const rx of patterns) {
    const m = text.match(rx);
    if (m && !SKIP_KEYWORDS.has(m[1])) return m[1];
  }
  return null;
}

function unquoteGitPath(p) {
  const trimmed = String(p || "").trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function parseUnifiedDiff(diffText) {
  const files = [];
  let current = null;
  let inHunk = false;
  let enclosingSymbol = null;
  let newLineNum = 0;
  let oldLineNum = 0;

  for (const rawLine of String(diffText || "").split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      if (current) files.push(current);
      inHunk = false;
      enclosingSymbol = null;
      const match = rawLine.match(/^diff --git (?:"?[a-z]\/.+?"?) (?:"?[a-z]\/(.+?)"?)$/);
      const filePath = match ? unquoteGitPath(match[1]) : "";
      current = {
        file: filePath,
        isNewFile: false,
        isTestOrDoc: isTestOrDocFile(filePath),
        addedLines: [],
        removedLines: [],
        symbols: new Set(),
      };
      continue;
    }

    if (!current) continue;

    // Header metadata only applies before the first hunk so `++` / `--` content lines are never misparsed.
    if (!inHunk) {
      if (rawLine.startsWith("new file mode ")) {
        current.isNewFile = true;
        continue;
      }

      if (rawLine.startsWith("+++ ")) {
        const rawPath = unquoteGitPath(rawLine.slice(4));
        const stripped = rawPath.replace(/^[a-z]\//, "");
        if (stripped && stripped !== "/dev/null") {
          current.file = stripped;
          current.isTestOrDoc = isTestOrDocFile(stripped);
        }
        continue;
      }

      if (rawLine.startsWith("--- ")) {
        continue;
      }
    }

    const hunk = rawLine.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) {
      inHunk = true;
      oldLineNum = Number(hunk[1]);
      newLineNum = Number(hunk[2]);
      enclosingSymbol = extractSymbolFromText(hunk[3] || "");
      if (enclosingSymbol) current.symbols.add(enclosingSymbol);
      continue;
    }

    if (!inHunk) continue;

    if (rawLine.startsWith("+")) {
      const text = rawLine.slice(1);
      current.addedLines.push({ line: newLineNum, text });
      if (enclosingSymbol) current.symbols.add(enclosingSymbol);
      const sym = extractSymbolFromText(text);
      if (sym) {
        current.symbols.add(sym);
        enclosingSymbol = sym;
      }
      newLineNum += 1;
      continue;
    }

    if (rawLine.startsWith("-")) {
      const text = rawLine.slice(1);
      current.removedLines.push({ line: oldLineNum, text });
      if (enclosingSymbol) current.symbols.add(enclosingSymbol);
      const sym = extractSymbolFromText(text);
      if (sym) current.symbols.add(sym);
      oldLineNum += 1;
      continue;
    }

    if (!rawLine.startsWith("\\")) {
      if (rawLine.startsWith(" ")) {
        const ctx = rawLine.slice(1);
        if (/^\}\s*;?$/.test(ctx)) {
          enclosingSymbol = null;
        } else {
          const ctxSym = extractSymbolFromText(ctx);
          if (ctxSym) enclosingSymbol = ctxSym;
        }
      }
      oldLineNum += 1;
      newLineNum += 1;
    }
  }

  if (current) files.push(current);

  return files.map((f) => ({
    ...f,
    modifiedSymbols: Array.from(f.symbols),
  }));
}

export function detectDiffHeuristics(parsedFiles) {
  const signals = [];

  for (const f of parsedFiles) {
    if (f.isTestOrDoc) continue;

    const addedText = f.addedLines.map((l) => l.text).join("\n");

    for (const { line, text } of f.addedLines) {
      const trimmed = text.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) continue;

      if (
        /\b(?:opts|options|config|cfg|params|args|props|settings)\.[A-Za-z_$][\w$]*\s*\|\|\s*(?!true\b|false\b)/.test(trimmed) ||
        /\b(?:timeout|limit|retries|delay|port|count|index|offset|min|max|size)[A-Za-z0-9_]*\s*\|\|\s*\d+\b/i.test(trimmed)
      ) {
        signals.push({
          kind: "falsy-fallback",
          file: f.file,
          line,
          snippet: trimmed.slice(0, 90),
          summary: `falsy fallback \`||\` in ${f.file}:${line}`,
        });
      }

      if (
        /\.\s*message\s*\.\s*(?:includes|indexOf|match|startsWith)\s*\(/.test(trimmed) ||
        /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(trimmed)
      ) {
        signals.push({
          kind: "callsite-bandaid",
          file: f.file,
          line,
          snippet: trimmed.slice(0, 90),
          summary: `possible band-aid in ${f.file}:${line}`,
        });
      }

      if (
        /\b(?:localStorage|sessionStorage|cache)\.clear\s*\(/.test(trimmed) ||
        /\b(?:reset\w*State|store\.reset)\s*\(/.test(trimmed)
      ) {
        signals.push({
          kind: "broad-state-reset",
          file: f.file,
          line,
          snippet: trimmed.slice(0, 90),
          summary: `broad state reset in ${f.file}:${line}`,
        });
      }
    }

    const removedErrorField = f.removedLines.find((l) =>
      /\b(?:\.code\b|statusCode\b|process\.exit\s*\()/.test(l.text),
    );
    if (removedErrorField && !/\b(?:\.code\b|statusCode\b|process\.exit\s*\()/.test(addedText)) {
      signals.push({
        kind: "error-contract",
        file: f.file,
        line: removedErrorField.line,
        snippet: removedErrorField.text.trim().slice(0, 90),
        summary: `error/exit contract changed in ${f.file}:${removedErrorField.line}`,
      });
    }
  }

  return signals;
}

function runGitSync(cwd, args, opts = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: opts.timeoutMs || GIT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer || GIT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (opts.allowExitOne && err && typeof err.status === "number" && err.status === 1 && typeof err.stdout === "string") {
      return err.stdout;
    }
    return null;
  }
}

async function runGitAsync(cwd, args, opts = {}) {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: opts.timeoutMs || GIT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer || GIT_MAX_BUFFER,
    });
    return stdout;
  } catch (err) {
    if (opts.allowExitOne && err && typeof err.code === "number" && err.code === 1 && typeof err.stdout === "string") {
      return err.stdout;
    }
    return null;
  }
}

function collectCandidateSymbols(parsedFiles) {
  const candidateSymbols = [];
  const seen = new Set();
  for (const f of parsedFiles) {
    if (f.isTestOrDoc || f.isNewFile) continue;
    for (const sym of f.modifiedSymbols) {
      if (seen.has(sym)) continue;
      seen.add(sym);
      candidateSymbols.push(sym);
      if (candidateSymbols.length >= MAX_SYMBOLS_TO_GREP) return candidateSymbols;
    }
  }
  return candidateSymbols;
}

function processGrepOutput(symbol, out, changedSet, minCallers) {
  if (!out) return null;
  const untouched = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => file && !changedSet.has(file) && !isTestOrDocFile(file));

  if (untouched.length < minCallers) return null;
  return {
    kind: "untouched-callers",
    symbol,
    count: untouched.length,
    files: untouched.slice(0, 10),
    summary: `${symbol}: ${untouched.length} untouched caller${untouched.length === 1 ? "" : "s"}`,
  };
}

export function formatBadge(signals) {
  if (!signals.length) return null;
  const callerHits = signals.filter((s) => s.kind === "untouched-callers");
  if (callerHits.length) {
    const total = callerHits.reduce((sum, h) => sum + h.count, 0);
    return `karen: ${total} untouched caller${total === 1 ? "" : "s"} (/karen-review)`;
  }
  const first = signals[0];
  const labelMap = {
    "falsy-fallback": "falsy fallback ||",
    "callsite-bandaid": "possible band-aid",
    "broad-state-reset": "broad state reset",
    "error-contract": "error contract changed",
  };
  const label = labelMap[first.kind] || first.kind;
  const extra = signals.length > 1 ? ` +${signals.length - 1}` : "";
  return `karen: ${label}${extra} (/karen-review)`;
}

function buildDiffCommonArgs() {
  return [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=3",
  ];
}

export function getDiffText(cwd, baseRef = null, opts = {}) {
  const repoRoot = runGitSync(cwd, ["rev-parse", "--show-toplevel"]);
  if (!repoRoot) return null;
  const root = repoRoot.trim();

  const gitOpts = {
    timeoutMs: opts.timeoutMs || (baseRef ? 15_000 : GIT_TIMEOUT_MS),
    maxBuffer: opts.maxBuffer || (baseRef ? 16 * 1024 * 1024 : GIT_MAX_BUFFER),
  };
  const common = buildDiffCommonArgs();

  if (baseRef) {
    const ref = typeof baseRef === "string" ? baseRef.trim() : "";
    if (!ref || ref.startsWith("-")) return null;
    return runGitSync(root, [...common, ref, "--"], gitOpts);
  }

  const hasHead = runGitSync(root, ["rev-parse", "--verify", "HEAD"]) !== null;
  if (hasHead) {
    return runGitSync(root, [...common, "HEAD", "--"], gitOpts);
  }

  // Unborn branch (no commits yet): combine unstaged + staged without duplicating HEAD.
  const unstaged = runGitSync(root, [...common, "--"], gitOpts);
  const staged = runGitSync(root, [...common, "--cached", "--"], gitOpts);
  if (unstaged === null && staged === null) return null;
  return [unstaged || "", staged || ""].filter(Boolean).join("\n");
}

async function getDiffTextAsync(root, baseRef = null, opts = {}) {
  const gitOpts = {
    timeoutMs: opts.timeoutMs || (baseRef ? 15_000 : GIT_TIMEOUT_MS),
    maxBuffer: opts.maxBuffer || (baseRef ? 16 * 1024 * 1024 : GIT_MAX_BUFFER),
  };
  const common = buildDiffCommonArgs();

  if (baseRef) {
    const ref = typeof baseRef === "string" ? baseRef.trim() : "";
    if (!ref || ref.startsWith("-")) return null;
    return runGitAsync(root, [...common, ref, "--"], gitOpts);
  }

  const hasHead = (await runGitAsync(root, ["rev-parse", "--verify", "HEAD"])) !== null;
  if (hasHead) {
    return runGitAsync(root, [...common, "HEAD", "--"], gitOpts);
  }

  const [unstaged, staged] = await Promise.all([
    runGitAsync(root, [...common, "--"], gitOpts),
    runGitAsync(root, [...common, "--cached", "--"], gitOpts),
  ]);
  if (unstaged === null && staged === null) return null;
  return [unstaged || "", staged || ""].filter(Boolean).join("\n");
}

export function findUntouchedCallers(cwd, parsedFiles, minCallers = 2) {
  const repoRoot = runGitSync(cwd, ["rev-parse", "--show-toplevel"]);
  const root = repoRoot ? repoRoot.trim() : cwd;
  const changedSet = new Set(parsedFiles.map((f) => f.file));
  const candidateSymbols = collectCandidateSymbols(parsedFiles);
  const hits = [];

  for (const symbol of candidateSymbols) {
    const out = runGitSync(
      root,
      ["-c", "core.quotepath=false", "grep", "--full-name", "-l", "-I", "-w", "-F", "--", symbol],
      { allowExitOne: true },
    );
    const hit = processGrepOutput(symbol, out, changedSet, minCallers);
    if (hit) hits.push(hit);
  }

  return hits;
}

async function findUntouchedCallersAsync(root, parsedFiles, minCallers = 2) {
  const changedSet = new Set(parsedFiles.map((f) => f.file));
  const candidateSymbols = collectCandidateSymbols(parsedFiles);
  const results = await Promise.all(
    candidateSymbols.map(async (symbol) => {
      const out = await runGitAsync(
        root,
        ["-c", "core.quotepath=false", "grep", "--full-name", "-l", "-I", "-w", "-F", "--", symbol],
        { allowExitOne: true },
      );
      return processGrepOutput(symbol, out, changedSet, minCallers);
    }),
  );
  return results.filter(Boolean);
}

function finalizeReport(diffText, started, parsedFiles, callerSignals) {
  const heuristicSignals = detectDiffHeuristics(parsedFiles);
  const signals = [...callerSignals, ...heuristicSignals];
  return {
    hasDiff: true,
    diffError: false,
    diffText,
    changedFiles: parsedFiles.map((f) => f.file).filter(Boolean),
    signals,
    badge: formatBadge(signals),
    elapsedMs: Date.now() - started,
  };
}

export function analyzeBlastRadius(cwd, opts = {}) {
  const started = Date.now();
  const minCallers = typeof opts.minCallers === "number" ? opts.minCallers : 2;
  const diffText = typeof opts.diffText === "string" ? opts.diffText : getDiffText(cwd, opts.baseRef || null, opts);

  if (diffText === null) {
    return { hasDiff: false, diffError: true, diffText: null, changedFiles: [], signals: [], badge: null, elapsedMs: Date.now() - started };
  }
  if (!diffText.trim()) {
    return { hasDiff: false, diffError: false, diffText: "", changedFiles: [], signals: [], badge: null, elapsedMs: Date.now() - started };
  }

  const parsedFiles = parseUnifiedDiff(diffText);
  const callerSignals = opts.skipCallerGrep ? [] : findUntouchedCallers(cwd, parsedFiles, minCallers);
  return finalizeReport(diffText, started, parsedFiles, callerSignals);
}

export async function analyzeBlastRadiusAsync(cwd, opts = {}) {
  const started = Date.now();
  const minCallers = typeof opts.minCallers === "number" ? opts.minCallers : 2;

  let diffText;
  let root = cwd;
  if (typeof opts.diffText === "string") {
    diffText = opts.diffText;
  } else {
    const repoRoot = await runGitAsync(cwd, ["rev-parse", "--show-toplevel"]);
    if (!repoRoot) {
      return { hasDiff: false, diffError: true, diffText: null, changedFiles: [], signals: [], badge: null, elapsedMs: Date.now() - started };
    }
    root = repoRoot.trim();
    diffText = await getDiffTextAsync(root, opts.baseRef || null, opts);
  }

  if (diffText === null) {
    return { hasDiff: false, diffError: true, diffText: null, changedFiles: [], signals: [], badge: null, elapsedMs: Date.now() - started };
  }
  if (!diffText.trim()) {
    return { hasDiff: false, diffError: false, diffText: "", changedFiles: [], signals: [], badge: null, elapsedMs: Date.now() - started };
  }

  const parsedFiles = parseUnifiedDiff(diffText);
  const callerSignals = opts.skipCallerGrep ? [] : await findUntouchedCallersAsync(root, parsedFiles, minCallers);
  return finalizeReport(diffText, started, parsedFiles, callerSignals);
}
