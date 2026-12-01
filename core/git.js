import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;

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

const DOC_OR_ASSET_EXT = /\.(md|mdx|txt|rst|svg|png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|eot|lock)$/i;
const DOC_OR_META_NAMES = /(^|\/)(license|copying|changelog|readme|\.gitignore|\.npmignore|\.editorconfig|\.prettierrc.*|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i;

export function isCodeFile(filePath) {
  const p = String(filePath || "").trim();
  if (!p) return false;
  if (DOC_OR_ASSET_EXT.test(p) || DOC_OR_META_NAMES.test(p)) return false;
  return true;
}

export function isTestFile(filePath) {
  const p = String(filePath || "").toLowerCase();
  return (
    /(^|\/)(test|tests|__tests__|spec|specs)\//.test(p) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(p) ||
    /_test\.(go|py|rb|rs)$/.test(p) ||
    /(^|\/)test_[^/]+\.py$/.test(p)
  );
}

export function extractSymbolFromText(text) {
  const patterns = [
    /\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]{2,})/,
    /\bexport\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]{2,})/,
    /\b(?:async\s+)?function\s+([A-Za-z_$][\w$]{2,})\s*\(/,
    /\bdef\s+([A-Za-z_][\w]{2,})\s*\(/,
    /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]{2,})\s*\(/,
    /\bclass\s+([A-Za-z_$][\w$]{2,})\b/,
  ];
  for (const rx of patterns) {
    const m = String(text || "").match(rx);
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
        addedLines: [],
        removedLines: [],
        symbols: new Set(),
      };
      continue;
    }

    if (!current) continue;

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
        }
        continue;
      }
      if (rawLine.startsWith("--- ")) continue;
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
    file: f.file,
    isNewFile: f.isNewFile,
    addedLines: f.addedLines,
    removedLines: f.removedLines,
    modifiedSymbols: Array.from(f.symbols),
  }));
}

// Deterministic SHA-256 fingerprint of ONLY code-file hunks (ignores docs/assets).
// Lets us detect tool-agnostic stale checks (sed -i, formatters, ast_rewrite, edit/write)
// and automatically clears false positives when an edit is reverted back to the tested state.
export function hashCodeDiff(diffText) {
  const files = parseUnifiedDiff(diffText).filter((f) => isCodeFile(f.file));
  const canonical = files
    .sort((a, b) => a.file.localeCompare(b.file))
    .map((f) => ({
      file: f.file,
      add: f.addedLines.map((l) => `${l.line}:${l.text}`),
      rem: f.removedLines.map((l) => `${l.line}:${l.text}`),
    }));
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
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

export function runGitSync(cwd, args, opts = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer || DEFAULT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (opts.allowExitOne && err && typeof err.status === "number" && err.status === 1 && typeof err.stdout === "string") {
      return err.stdout;
    }
    return null;
  }
}

export async function runGitAsync(cwd, args, opts = {}) {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer || DEFAULT_MAX_BUFFER,
    });
    return stdout;
  } catch (err) {
    if (opts.allowExitOne && err && typeof err.code === "number" && err.code === 1 && typeof err.stdout === "string") {
      return err.stdout;
    }
    return null;
  }
}

export function getDiffText(cwd, baseRef = null, opts = {}) {
  const rootRaw = runGitSync(cwd, ["rev-parse", "--show-toplevel"]);
  if (!rootRaw) return null;
  const root = rootRaw.trim();
  const gitOpts = {
    timeoutMs: opts.timeoutMs || (baseRef ? 15_000 : DEFAULT_TIMEOUT_MS),
    maxBuffer: opts.maxBuffer || (baseRef ? 16 * 1024 * 1024 : DEFAULT_MAX_BUFFER),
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

  const unstaged = runGitSync(root, [...common, "--"], gitOpts);
  const staged = runGitSync(root, [...common, "--cached", "--"], gitOpts);
  if (unstaged === null && staged === null) return null;
  return [unstaged || "", staged || ""].filter(Boolean).join("\n");
}

export async function getDiffTextAsync(cwd, baseRef = null, opts = {}) {
  const rootRaw = await runGitAsync(cwd, ["rev-parse", "--show-toplevel"]);
  if (!rootRaw) return null;
  const root = rootRaw.trim();
  const gitOpts = {
    timeoutMs: opts.timeoutMs || (baseRef ? 15_000 : DEFAULT_TIMEOUT_MS),
    maxBuffer: opts.maxBuffer || (baseRef ? 16 * 1024 * 1024 : DEFAULT_MAX_BUFFER),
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
