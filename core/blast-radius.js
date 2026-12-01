import {
  getDiffText,
  getDiffTextAsync,
  isCodeFile,
  isTestFile,
  parseUnifiedDiff,
  runGitAsync,
  runGitSync,
} from "./git.js";

const MAX_SYMBOLS_TO_GREP = 8;

function collectCandidateSymbols(parsedFiles) {
  const symbols = [];
  const seen = new Set();
  for (const f of parsedFiles) {
    if (!isCodeFile(f.file) || isTestFile(f.file) || f.isNewFile) continue;
    for (const sym of f.modifiedSymbols) {
      if (seen.has(sym)) continue;
      seen.add(sym);
      symbols.push(sym);
      if (symbols.length >= MAX_SYMBOLS_TO_GREP) return symbols;
    }
  }
  return symbols;
}

function formatCallerHit(symbol, out, changedSet, minCallers) {
  if (!out) return null;
  const untouched = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => file && !changedSet.has(file) && isCodeFile(file) && !isTestFile(file));

  if (untouched.length < minCallers) return null;
  return {
    kind: "untouched-callers",
    symbol,
    count: untouched.length,
    files: untouched.slice(0, 10),
    summary: `${symbol}: ${untouched.length} untouched caller${untouched.length === 1 ? "" : "s"}`,
  };
}

export function formatBlastBadge(callerHits) {
  if (!callerHits.length) return null;
  const total = callerHits.reduce((sum, h) => sum + h.count, 0);
  return `karen: ${total} untouched caller${total === 1 ? "" : "s"} (/karen-check)`;
}

export function analyzeBlastRadius(cwd, opts = {}) {
  const started = Date.now();
  const minCallers = typeof opts.minCallers === "number" ? opts.minCallers : 2;
  const diffText = typeof opts.diffText === "string" ? opts.diffText : getDiffText(cwd, opts.baseRef || null, opts);

  if (diffText === null) {
    return { hasDiff: false, diffError: true, changedFiles: [], callerHits: [], badge: null, elapsedMs: Date.now() - started };
  }
  if (!diffText.trim()) {
    return { hasDiff: false, diffError: false, changedFiles: [], callerHits: [], badge: null, elapsedMs: Date.now() - started };
  }

  const rootRaw = runGitSync(cwd, ["rev-parse", "--show-toplevel"]);
  const root = rootRaw ? rootRaw.trim() : cwd;
  const parsedFiles = parseUnifiedDiff(diffText);
  const changedSet = new Set(parsedFiles.map((f) => f.file));
  const candidateSymbols = collectCandidateSymbols(parsedFiles);
  const callerHits = [];

  for (const symbol of candidateSymbols) {
    const out = runGitSync(
      root,
      ["-c", "core.quotepath=false", "grep", "--full-name", "-l", "-I", "-w", "-F", "--", symbol],
      { allowExitOne: true },
    );
    const hit = formatCallerHit(symbol, out, changedSet, minCallers);
    if (hit) callerHits.push(hit);
  }

  return {
    hasDiff: true,
    diffError: false,
    changedFiles: parsedFiles.map((f) => f.file).filter(Boolean),
    callerHits,
    badge: formatBlastBadge(callerHits),
    elapsedMs: Date.now() - started,
  };
}

export async function analyzeBlastRadiusAsync(cwd, opts = {}) {
  const started = Date.now();
  const minCallers = typeof opts.minCallers === "number" ? opts.minCallers : 2;

  let diffText;
  let root = cwd;
  if (typeof opts.diffText === "string") {
    diffText = opts.diffText;
    const rootRaw = await runGitAsync(cwd, ["rev-parse", "--show-toplevel"]);
    if (rootRaw) root = rootRaw.trim();
  } else {
    const rootRaw = await runGitAsync(cwd, ["rev-parse", "--show-toplevel"]);
    if (!rootRaw) {
      return { hasDiff: false, diffError: true, changedFiles: [], callerHits: [], badge: null, elapsedMs: Date.now() - started };
    }
    root = rootRaw.trim();
    diffText = await getDiffTextAsync(root, opts.baseRef || null, opts);
  }

  if (diffText === null) {
    return { hasDiff: false, diffError: true, changedFiles: [], callerHits: [], badge: null, elapsedMs: Date.now() - started };
  }
  if (!diffText.trim()) {
    return { hasDiff: false, diffError: false, changedFiles: [], callerHits: [], badge: null, elapsedMs: Date.now() - started };
  }

  const parsedFiles = parseUnifiedDiff(diffText);
  const changedSet = new Set(parsedFiles.map((f) => f.file));
  const candidateSymbols = collectCandidateSymbols(parsedFiles);

  const hits = await Promise.all(
    candidateSymbols.map(async (symbol) => {
      const out = await runGitAsync(
        root,
        ["-c", "core.quotepath=false", "grep", "--full-name", "-l", "-I", "-w", "-F", "--", symbol],
        { allowExitOne: true },
      );
      return formatCallerHit(symbol, out, changedSet, minCallers);
    }),
  );

  const callerHits = hits.filter(Boolean);
  return {
    hasDiff: true,
    diffError: false,
    changedFiles: parsedFiles.map((f) => f.file).filter(Boolean),
    callerHits,
    badge: formatBlastBadge(callerHits),
    elapsedMs: Date.now() - started,
  };
}
