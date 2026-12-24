import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { analyzeBlastRadius, analyzeBlastRadiusAsync } from "../core/blast-radius.js";
import { getDiffTextAsync, hashCodeDiff, isCodeFile } from "../core/git.js";
import {
  auditReceipt,
  formatBouncePrompt,
  inspectDiffForCheats,
  isVerificationCommand,
} from "../core/receipt.js";
import {
  ACTIVE_LEVELS,
  DEFAULT_MODE,
  RUNTIME_MODES,
  getCheckConfig,
  getDefaultMode,
  getHideStatus,
  getNoNudge,
  getQuietStartup,
  isDeactivationCommand,
  normalizeMode,
  writeDefaultMode,
} from "./config.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_PATH = path.join(__dirname, "..", "skills", "karen", "SKILL.md");
const MAX_CHECK_TAIL_LINES = 80;
const MAX_CHECK_TAIL_CHARS = 8000;

export const MAX_BOUNCES = {
  mild: 0,
  full: 1,
  hoa: 2,
};

const PATCH_PATH_RX = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+?)\s*$/;

export function extractEditedPaths(toolName, args = {}, result = null, isError = false) {
  const name = String(toolName || "").toLowerCase();
  const seen = new Set();
  const add = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed) seen.add(trimmed);
  };

  if (name === "edit" || name === "write") {
    if (!isError) add(args?.path);
    return [...seen];
  }

  if (name === "apply_patch" || name === "replace_text" || name === "write_files") {
    if (args?.preview === true || result?.details?.preview === true) return [];
    // Partial failures can still write some files; trust reported modifiedFiles when present.
    if (Array.isArray(result?.details?.modifiedFiles)) {
      for (const filePath of result.details.modifiedFiles) add(filePath);
      return [...seen];
    }
    if (isError) return [];
    if (name === "apply_patch" && typeof args?.input === "string") {
      for (const line of args.input.split(/\r?\n/)) {
        const match = PATCH_PATH_RX.exec(line);
        if (match) add(match[1]);
      }
      return [...seen];
    }
    if (Array.isArray(args?.files)) {
      for (const file of args.files) add(file?.path);
    }
    return [...seen];
  }

  return [];
}

function tailOutput(text) {
  const lines = String(text || "").trimEnd().split(/\r?\n/);
  const sliced = lines.slice(-MAX_CHECK_TAIL_LINES).join("\n");
  return sliced.length > MAX_CHECK_TAIL_CHARS ? sliced.slice(-MAX_CHECK_TAIL_CHARS) : sliced;
}

export async function runCheckCommandAsync(command, cwd, timeoutMs = 120_000) {
  const shell = process.platform === "win32" ? "cmd" : "bash";
  const args = process.platform === "win32" ? ["/c", command] : ["-c", command];
  try {
    const { stdout, stderr } = await execFileAsync(shell, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      encoding: "utf8",
    });
    return { passed: true, exitCode: 0, output: tailOutput([stdout, stderr].filter(Boolean).join("\n")) };
  } catch (err) {
    const out = [err?.stdout, err?.stderr, err?.message].filter(Boolean).join("\n");
    const exitCode = typeof err?.code === "number" ? err.code : 1;
    return { passed: false, exitCode, output: tailOutput(out) };
  }
}

function formatCheckFailurePrompt(command, result, level, extraViolations = []) {
  const lines = [
    `KAREN RECEIPT GATE (${level}) - check command failed (exit ${result.exitCode}): \`${command}\``,
    "",
  ];
  if (result.output) {
    lines.push("```text");
    lines.push(result.output);
    lines.push("```");
    lines.push("");
  }
  for (const v of extraViolations) {
    lines.push(`- [${v.code}] ${v.summary}. Next: ${v.action}`);
  }
  if (extraViolations.length) lines.push("");
  lines.push("Fix the failing check cleanly (do not weaken tests or work around checks) and re-run verification.");
  return lines.join("\n");
}

const COMMAND_DESCRIPTION = `Receipt completion gate: ${RUNTIME_MODES.join("|")}, check, status, default <mode>`;

export function stripFrontmatter(markdown) {
  return String(markdown || "").replace(/^---[\s\S]*?---\s*/, "").trim();
}

export function filterSkillBodyForMode(markdown, mode = "full") {
  const effective = normalizeMode(mode);
  const activeLevel = effective && effective !== "off" ? effective : "full";
  const body = stripFrontmatter(markdown);

  return body
    .split(/\r?\n/)
    .filter((line) => {
      const tableLabel = line.match(/^\|\s*\*\*(.+?)\*\*\s*\|/);
      if (tableLabel) {
        const labelMode = normalizeMode(tableLabel[1].trim());
        if (labelMode && ACTIVE_LEVELS.includes(labelMode)) {
          return labelMode === activeLevel;
        }
      }
      return true;
    })
    .join("\n");
}

export function getKarenInstructions(mode = "full", skillPath = SKILL_PATH) {
  const effective = normalizeMode(mode);
  const activeLevel = effective && effective !== "off" ? effective : "full";
  const body = filterSkillBodyForMode(fs.readFileSync(skillPath, "utf8"), activeLevel);
  return `KAREN RECEIPT GATE ACTIVE - level: ${activeLevel}\n\n${body}`;
}

export function completeKarenArgs(prefix) {
  const typed = String(prefix || "").trimStart().toLowerCase();
  const values = [
    ...RUNTIME_MODES,
    "check",
    "status",
    ...RUNTIME_MODES.map((m) => `default ${m}`),
  ].filter((v) => v.startsWith(typed));
  return values.length ? values.map((value) => ({ value, label: value })) : null;
}

export function resolveSessionMode(entries, fallbackMode = DEFAULT_MODE) {
  const fallback = normalizeMode(fallbackMode) || DEFAULT_MODE;
  if (!Array.isArray(entries)) return fallback;

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.type !== "custom" || entry?.customType !== "karen-mode") continue;
    const mode = normalizeMode(entry?.data?.mode);
    if (mode) return mode;
  }

  return fallback;
}

export function parseKarenCommand(text, defaultMode = DEFAULT_MODE, currentMode = null) {
  const fallback = normalizeMode(defaultMode) || DEFAULT_MODE;
  const raw = String(text || "").trim();
  const normalizedText = raw.toLowerCase();

  if (!normalizedText) {
    if (currentMode && currentMode !== "off") return { type: "status" };
    return { type: "set-mode", mode: fallback === "off" ? "full" : fallback };
  }

  const match = raw.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const primary = match[1].toLowerCase();
  const rest = (match[2] || "").trim();

  if (primary === "status") return { type: "status" };
  if (primary === "check") return { type: "check", baseRef: rest || null };

  if (primary === "default") {
    const mode = normalizeMode(rest);
    return mode ? { type: "set-default", mode } : { type: "invalid", reason: "invalid-default-mode" };
  }

  const mode = normalizeMode(primary);
  if (mode && !rest) return { type: "set-mode", mode };
  if (mode && rest) return { type: "invalid", reason: "unexpected-args", mode: primary };

  return { type: "invalid", reason: "invalid-mode", mode: primary };
}

function extractMessageText(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

export default function karenExtension(pi, deps = {}) {
  const readDiffAsync = deps.getDiffTextAsync || getDiffTextAsync;
  const scanBlastAsync = deps.analyzeBlastRadiusAsync || analyzeBlastRadiusAsync;
  const execCheckAsync = deps.runCheckCommandAsync || runCheckCommandAsync;

  let currentMode = DEFAULT_MODE;
  let configuredDefaultMode = getDefaultMode();
  let hideStatus = getHideStatus();
  let noNudge = getNoNudge();
  let isActive = false;
  let lastCtx = null;

  // Per-user-turn receipt ledger + baseline dirty-tree snapshot
  let seq = 0;
  let bounces = 0;
  let checkRetries = 0;
  let inBounceContinuation = false;
  let edits = [];
  let checks = [];
  let lastAssistantText = "";
  let baselineDiffText = null;
  let baselineCodeHash = null;
  let lastVerifiedCodeHash = null;
  let statusNote = null;
  let nudgeBadge = null;
  let scanSeq = 0;
  const inflightTools = new Map();

  function resetLedger() {
    seq = 0;
    bounces = 0;
    checkRetries = 0;
    inBounceContinuation = false;
    edits = [];
    checks = [];
    lastAssistantText = "";
    baselineDiffText = null;
    baselineCodeHash = null;
    lastVerifiedCodeHash = null;
    statusNote = null;
    inflightTools.clear();
  }

  function syncStatus(ctx) {
    if (ctx) lastCtx = ctx;
    const c = ctx || lastCtx;
    if (hideStatus || !c?.ui?.setStatus) return;

    let theme;
    try {
      theme = c.ui.theme;
      if (!theme?.fg) return;
    } catch {
      return;
    }

    if (!currentMode || currentMode === "off") {
      if (nudgeBadge && !noNudge) {
        c.ui.setStatus("karen", theme.fg("dim", "○ ") + theme.fg("muted", nudgeBadge));
      } else {
        c.ui.setStatus("karen", undefined);
      }
      return;
    }

    const indicator = isActive ? theme.fg("accent", "●") : theme.fg("dim", "○");
    const suffix = statusNote ? ` (${statusNote})` : "";
    c.ui.setStatus(
      "karen",
      indicator +
        " " +
        theme.fg("muted", "karen: ") +
        theme.fg("text", currentMode.toUpperCase() + suffix),
    );
  }

  async function refreshBlastNudgeAsync(ctx) {
    const mySeq = ++scanSeq;
    if (noNudge || currentMode !== "off") {
      nudgeBadge = null;
      syncStatus(ctx);
      return;
    }
    try {
      const report = await scanBlastAsync(ctx?.cwd || process.cwd());
      if (mySeq !== scanSeq || currentMode !== "off" || noNudge) return;
      nudgeBadge = report?.badge || null;
    } catch {
      if (mySeq !== scanSeq) return;
      nudgeBadge = null;
    }
    syncStatus(ctx);
  }

  function setMode(mode, ctx) {
    const normalized = normalizeMode(mode);
    if (!normalized) return;

    scanSeq += 1;
    currentMode = normalized;
    statusNote = null;
    if (normalized !== "off") nudgeBadge = null;
    pi.appendEntry("karen-mode", { mode: normalized });
    syncStatus(ctx);
    ctx?.ui?.notify?.(`Karen receipt gate set to ${normalized}.`, "info");
  }

  async function runOneShotCheck(baseRef, ctx) {
    const cwd = ctx?.cwd || process.cwd();
    const diffText = await readDiffAsync(cwd, baseRef || null);
    if (diffText === null) {
      ctx?.ui?.notify?.("Karen check failed: invalid ref or not inside a git repository.", "warning");
      return;
    }
    if (!diffText.trim()) {
      ctx?.ui?.notify?.("Karen check: no diff to inspect.", "info");
      return;
    }

    const { weakenedTests, unfinishedStubs } = inspectDiffForCheats(diffText);
    const blast = await scanBlastAsync(cwd, { diffText, minCallers: 1 });
    const receiptItems = currentMode === "hoa" ? [...weakenedTests, ...unfinishedStubs] : weakenedTests;

    const parts = [];
    if (receiptItems.length) {
      parts.push(...receiptItems.slice(0, 3).map((v) => `[${v.code}] ${v.summary}`));
    }
    if (blast?.callerHits?.length) {
      parts.push(...blast.callerHits.slice(0, 2).map((h) => h.summary));
    }

    if (!parts.length) {
      ctx?.ui?.notify?.("Karen check: clean diff (0 weakened tests, 0 untouched-caller alerts).", "info");
      return;
    }

    const level = receiptItems.length ? "warning" : "info";
    ctx?.ui?.notify?.(`Karen check: ${parts.join("; ")}`, level);
  }

  pi.registerCommand("karen", {
    description: COMMAND_DESCRIPTION,
    getArgumentCompletions: (prefix) => completeKarenArgs(prefix),
    handler: async (args, ctx) => {
      const parsed = parseKarenCommand(args, configuredDefaultMode, currentMode);

      if (parsed.type === "status") {
        const checkCfg = getCheckConfig(ctx?.cwd || lastCtx?.cwd || process.cwd());
        const checkInfo = checkCfg.command ? `, checkCommand: ${checkCfg.command}` : "";
        ctx?.ui?.notify?.(
          `Karen receipt gate: current ${currentMode} (default ${configuredDefaultMode}${checkInfo})`,
          "info",
        );
        return;
      }

      if (parsed.type === "check") {
        await runOneShotCheck(parsed.baseRef, ctx);
        return;
      }

      if (parsed.type === "set-default") {
        try {
          const written = writeDefaultMode(parsed.mode);
          if (written) {
            configuredDefaultMode = getDefaultMode();
            const msg = configuredDefaultMode === written
              ? `Default Karen mode set to ${written}.`
              : `Saved default ${written}, but KAREN_DEFAULT_MODE keeps default at ${configuredDefaultMode}.`;
            ctx?.ui?.notify?.(msg, "info");
          }
        } catch (err) {
          ctx?.ui?.notify?.(`Failed to save default mode: ${err.message}`, "error");
        }
        return;
      }

      if (parsed.type === "set-mode") {
        setMode(parsed.mode, ctx);
        return;
      }

      ctx?.ui?.notify?.("Usage: /karen [mild|full|hoa|off|check|status|default <mode>]", "warning");
    },
  });

  pi.registerCommand("karen-check", {
    description: "Zero-LLM check of current diff for weakened tests, stubs, and untouched callers",
    handler: async (args, ctx) => runOneShotCheck(String(args || "").trim() || null, ctx),
  });

  pi.on("input", async (event, ctx) => {
    if (event?.source === "extension") return;
    if (currentMode !== "off" && isDeactivationCommand(event?.text)) {
      setMode("off", ctx);
      return { action: "handled" };
    }
  });

  function restoreSessionMode(ctx) {
    scanSeq += 1;
    resetLedger();
    nudgeBadge = null;
    const entries = ctx?.sessionManager?.getBranch?.() || ctx?.sessionManager?.getEntries?.() || [];
    currentMode = resolveSessionMode(entries, configuredDefaultMode);
    syncStatus(ctx);
  }

  pi.on("session_start", async (_event, ctx) => {
    configuredDefaultMode = getDefaultMode();
    hideStatus = getHideStatus();
    noNudge = getNoNudge();
    restoreSessionMode(ctx);
    if (currentMode !== "off" && !getQuietStartup()) {
      ctx?.ui?.notify?.(`Karen receipt gate loaded: ${currentMode}`, "info");
    }
  });

  pi.on("session_tree", async (_event, ctx) => {
    restoreSessionMode(ctx);
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (!inBounceContinuation) {
      resetLedger();
      // Snapshot dirty-tree baseline so pre-existing TODOs/.skips never blame the agent.
      if (currentMode && currentMode !== "off") {
        const baseDiff = await readDiffAsync(ctx?.cwd || lastCtx?.cwd || process.cwd());
        if (typeof baseDiff === "string") {
          baselineDiffText = baseDiff;
          baselineCodeHash = hashCodeDiff(baseDiff);
        }
      }
    }

    if (!currentMode || currentMode === "off") {
      if (event?.systemPromptOptions?.sections) {
        delete event.systemPromptOptions.sections.karen;
      }
      return;
    }

    const instructions = getKarenInstructions(currentMode);
    const sections = event?.systemPromptOptions?.sections;
    if (sections && typeof sections === "object") {
      sections.karen = instructions;
      return;
    }

    if (Array.isArray(event?.systemPrompt)) {
      return { systemPrompt: [...event.systemPrompt, instructions] };
    }

    const base = event?.systemPrompt ? `${event.systemPrompt}\n\n` : "";
    return { systemPrompt: `${base}${instructions}` };
  });

  pi.on("agent_start", async (_event, ctx) => {
    isActive = true;
    syncStatus(ctx);
  });

  pi.on("tool_execution_start", async (event) => {
    if (!event?.toolCallId) return;
    inflightTools.set(event.toolCallId, {
      toolName: String(event.toolName || "").toLowerCase(),
      args: event.args || {},
    });
  });

  pi.on("tool_execution_end", async (event, ctx) => {
    const info = inflightTools.get(event?.toolCallId) || {
      toolName: String(event?.toolName || "").toLowerCase(),
      args: event?.args || {},
    };
    inflightTools.delete(event?.toolCallId);

    const editedPaths = extractEditedPaths(info.toolName, info.args, event?.result, Boolean(event?.isError));
    if (editedPaths.length > 0) {
      for (const editedPath of editedPaths) {
        edits.push({ seq: ++seq, path: editedPath });
      }
      return;
    }

    if (info.toolName === "bash" && typeof info.args?.command === "string") {
      const command = info.args.command.trim();
      if (isVerificationCommand(command)) {
        const passed = !event?.isError;
        checks.push({
          seq: ++seq,
          command,
          passed,
          isVerification: true,
        });
        // Snapshot exact code-diff hash at the moment verification passed (catches bash/formatter edits later).
        if (passed && currentMode && currentMode !== "off") {
          const verifiedDiff = await readDiffAsync(ctx?.cwd || lastCtx?.cwd || process.cwd());
          if (typeof verifiedDiff === "string") {
            lastVerifiedCodeHash = hashCodeDiff(verifiedDiff);
          }
        }
      }
    }
  });

  pi.on("message_end", async (event) => {
    if (event?.message?.role === "assistant") {
      const text = extractMessageText(event.message);
      if (text.trim()) lastAssistantText = text;
    }
  });

  pi.on("agent_end", async (_event, ctx) => {
    isActive = false;
    syncStatus(ctx);
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (!currentMode || currentMode === "off") return;
    if (event?.aborted) return;

    const cwd = ctx?.cwd || lastCtx?.cwd || process.cwd();
    const diffText = await readDiffAsync(cwd);
    const currentCodeHash = typeof diffText === "string" ? hashCodeDiff(diffText) : null;
    const hashChanged = baselineCodeHash !== null && currentCodeHash !== null && currentCodeHash !== baselineCodeHash;

    if (!edits.length && !checks.length && !hashChanged) return;

    // Optional active check command (configured in user config or KAREN_CHECK_COMMAND):
    // runs on settle when code changed and no fresh passing verification covers the current tree.
    const checkCfg = getCheckConfig(cwd);
    if (checkCfg.command && (currentMode === "full" || currentMode === "hoa")) {
      const codeEdits = edits.filter((e) => isCodeFile(e.path));
      const lastCodeEdit = codeEdits.length ? codeEdits.reduce((a, b) => (b.seq >= a.seq ? b : a)) : null;
      const hasCodeChange = Boolean(lastCodeEdit) || hashChanged;
      const passingChecks = checks.filter((c) => c.passed && (c.isVerification ?? isVerificationCommand(c.command)));
      const lastPassingCheck = passingChecks.length
        ? passingChecks.reduce((a, b) => (b.seq >= a.seq ? b : a))
        : null;
      const emptyHash = hashCodeDiff("");
      const hashStale =
        lastPassingCheck !== null &&
        lastVerifiedCodeHash !== null &&
        currentCodeHash !== null &&
        currentCodeHash !== lastVerifiedCodeHash;
      const hashRevertedClean =
        lastPassingCheck !== null &&
        lastVerifiedCodeHash !== null &&
        currentCodeHash !== null &&
        currentCodeHash === lastVerifiedCodeHash &&
        currentCodeHash !== emptyHash;
      const seqStale = Boolean(lastCodeEdit && lastPassingCheck && lastCodeEdit.seq > lastPassingCheck.seq);
      const hasFreshPass = Boolean(lastPassingCheck) && !hashStale && (hashRevertedClean || !seqStale);

      if (hasCodeChange && !hasFreshPass) {
        const result = await execCheckAsync(checkCfg.command, cwd, checkCfg.timeoutMs);
        checks.push({
          seq: ++seq,
          command: checkCfg.command,
          passed: result.passed,
          isVerification: true,
        });

        if (result.passed) {
          checkRetries = 0;
          if (currentCodeHash !== null) lastVerifiedCodeHash = currentCodeHash;
        } else {
          checkRetries += 1;
          if (checkRetries <= checkCfg.maxRetries) {
            inBounceContinuation = true;
            statusNote = `check failed ${checkRetries}/${checkCfg.maxRetries}`;
            syncStatus(ctx);

            const preAudit = auditReceipt({
              edits,
              checks,
              finalReply: lastAssistantText,
              diffText: diffText || "",
              baselineDiffText,
              baselineCodeHash,
              lastVerifiedCodeHash,
              currentCodeHash,
              level: currentMode,
            });
            const extraViolations = preAudit.violations.filter(
              (v) => v.code !== "failed-check" && v.code !== "stale-check",
            );

            return {
              entries: [
                ...(event?.entries || []),
                {
                  type: "custom_message",
                  customType: "karen-receipt-gate",
                  content: formatCheckFailurePrompt(checkCfg.command, result, currentMode, extraViolations),
                  display: true,
                },
              ],
              continue: true,
            };
          }

          statusNote = `check failed (${checkCfg.maxRetries}/${checkCfg.maxRetries})`;
          syncStatus(ctx);
          ctx?.ui?.notify?.(
            `Karen checkCommand still failing after ${checkCfg.maxRetries} tries: ${checkCfg.command}`,
            "warning",
          );
          return;
        }
      }
    }

    const audit = auditReceipt({
      edits,
      checks,
      finalReply: lastAssistantText,
      diffText: diffText || "",
      baselineDiffText,
      baselineCodeHash,
      lastVerifiedCodeHash,
      currentCodeHash,
      level: currentMode,
    });

    if (audit.ok) {
      statusNote = "receipt ok";
      syncStatus(ctx);
      return;
    }

    const limit = MAX_BOUNCES[currentMode] ?? 0;

    if (bounces < limit) {
      bounces += 1;
      inBounceContinuation = true;
      statusNote = `bounced ${bounces}/${limit}`;
      syncStatus(ctx);

      return {
        entries: [
          ...(event?.entries || []),
          {
            type: "custom_message",
            customType: "karen-receipt-gate",
            content: formatBouncePrompt(audit.violations, currentMode),
            display: true,
          },
        ],
        continue: true,
      };
    }

    statusNote = `${audit.violations.length} receipt issue${audit.violations.length === 1 ? "" : "s"}`;
    syncStatus(ctx);
    const summary = audit.violations.slice(0, 3).map((v) => `[${v.code}] ${v.summary}`).join("; ");
    ctx?.ui?.notify?.(`Karen receipt warning: ${summary}`, "warning");
  });

  pi.on("agent_settled", async (_event, ctx) => {
    isActive = false;
    inBounceContinuation = false;
    if (currentMode === "off") {
      void refreshBlastNudgeAsync(ctx);
    } else {
      syncStatus(ctx);
    }
  });
}

export {
  ACTIVE_LEVELS,
  DEFAULT_MODE,
  RUNTIME_MODES,
  analyzeBlastRadius,
  analyzeBlastRadiusAsync,
  getDefaultMode,
  writeDefaultMode,
};
