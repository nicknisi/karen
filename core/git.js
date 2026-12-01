import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;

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
  let newLineNum = 0;
  let oldLineNum = 0;

  for (const rawLine of String(diffText || "").split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      if (current) files.push(current);
      inHunk = false;
      const match = rawLine.match(/^diff --git (?:"?[a-z]\/.+?"?) (?:"?[a-z]\/(.+?)"?)$/);
      const filePath = match ? unquoteGitPath(match[1]) : "";
      current = {
        file: filePath,
        isNewFile: false,
        addedLines: [],
        removedLines: [],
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

    const hunk = rawLine.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      inHunk = true;
      oldLineNum = Number(hunk[1]);
      newLineNum = Number(hunk[2]);
      continue;
    }

    if (!inHunk) continue;

    if (rawLine.startsWith("+")) {
      current.addedLines.push({ line: newLineNum, text: rawLine.slice(1) });
      newLineNum += 1;
      continue;
    }

    if (rawLine.startsWith("-")) {
      current.removedLines.push({ line: oldLineNum, text: rawLine.slice(1) });
      oldLineNum += 1;
      continue;
    }

    if (!rawLine.startsWith("\\")) {
      oldLineNum += 1;
      newLineNum += 1;
    }
  }

  if (current) files.push(current);
  return files;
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

function runGitSync(cwd, args, opts = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer || DEFAULT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

async function runGitAsync(cwd, args, opts = {}) {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer || DEFAULT_MAX_BUFFER,
    });
    return stdout;
  } catch {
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
