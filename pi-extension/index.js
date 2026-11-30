import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MODE,
  RUNTIME_MODES,
  getDefaultMode,
  getHideStatus,
  getQuietStartup,
  isDeactivationCommand,
  normalizeMode,
  writeDefaultMode,
} from "./config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_PATH = path.join(__dirname, "..", "skills", "karen", "SKILL.md");

const COMMAND_DESCRIPTION = "Compatibility guard: on, off, review, status, default <on|off>";

export function stripFrontmatter(markdown) {
  return String(markdown || "").replace(/^---[\s\S]*?---\s*/, "").trim();
}

export function getKarenInstructions(skillPath = SKILL_PATH) {
  const body = stripFrontmatter(fs.readFileSync(skillPath, "utf8"));
  return `KAREN MODE ACTIVE\n\n${body}`;
}

export function completeKarenArgs(prefix) {
  const typed = String(prefix || "").trimStart().toLowerCase();
  const values = [
    ...RUNTIME_MODES,
    "review",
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
  const raw = String(text || "").trim();
  const normalizedText = raw.toLowerCase();

  if (!normalizedText) {
    if (currentMode === "on") return { type: "status" };
    return { type: "set-mode", mode: "on" };
  }

  const match = raw.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const primary = match[1].toLowerCase();
  const rest = (match[2] || "").trim();

  if (primary === "status") return { type: "status" };
  if (primary === "review") return { type: "review", args: rest };

  if (primary === "default") {
    const mode = normalizeMode(rest);
    return mode ? { type: "set-default", mode } : { type: "invalid", reason: "invalid-default-mode" };
  }

  const mode = normalizeMode(primary);
  if (mode && !rest) return { type: "set-mode", mode };
  if (mode && rest) return { type: "invalid", reason: "unexpected-args", mode: primary };

  return { type: "invalid", reason: "invalid-mode", mode: primary };
}

export default function karenExtension(pi) {
  let currentMode = DEFAULT_MODE;
  let configuredDefaultMode = getDefaultMode();
  let hideStatus = getHideStatus();
  let isActive = false;
  let lastCtx = null;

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

    if (currentMode !== "on") {
      c.ui.setStatus("karen", undefined);
      return;
    }

    const indicator = isActive ? theme.fg("accent", "●") : theme.fg("dim", "○");
    c.ui.setStatus("karen", indicator + " " + theme.fg("muted", "karen: ") + theme.fg("text", "ON"));
  }

  function setMode(mode, ctx) {
    const normalized = normalizeMode(mode);
    if (!normalized) return;

    currentMode = normalized;
    pi.appendEntry("karen-mode", { mode: normalized });
    syncStatus(ctx);
    ctx?.ui?.notify?.(`Karen mode set to ${normalized}.`, "info");
  }

  function sendReview(args, ctx) {
    const target = String(args || "").trim();
    const message = target
      ? `/skill:karen Review for compatibility regressions without editing files: ${target}`
      : "/skill:karen Review the current diff for compatibility regressions without editing files.";

    if (ctx?.isIdle?.() === false) {
      pi.sendUserMessage(message, { expandPromptTemplates: true, deliverAs: "followUp" });
      ctx?.ui?.notify?.("Karen review queued as follow-up.", "info");
      return;
    }

    pi.sendUserMessage(message, { expandPromptTemplates: true });
  }

  pi.registerCommand("karen", {
    description: COMMAND_DESCRIPTION,
    getArgumentCompletions: (prefix) => completeKarenArgs(prefix),
    handler: async (args, ctx) => {
      const parsed = parseKarenCommand(args, configuredDefaultMode, currentMode);

      if (parsed.type === "status") {
        ctx?.ui?.notify?.(`Karen: current ${currentMode} (default ${configuredDefaultMode})`, "info");
        return;
      }

      if (parsed.type === "review") {
        sendReview(parsed.args, ctx);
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

      ctx?.ui?.notify?.("Usage: /karen [on|off|review|status|default on|default off]", "warning");
    },
  });

  pi.registerCommand("karen-review", {
    description: "One-shot compatibility review of the current diff (no edits)",
    handler: (args, ctx) => sendReview(args, ctx),
  });

  pi.on("input", async (event, ctx) => {
    if (event?.source === "extension") return;
    if (currentMode === "on" && isDeactivationCommand(event?.text)) {
      setMode("off", ctx);
    }
  });

  function restoreSessionMode(ctx) {
    const entries = ctx?.sessionManager?.getBranch?.() || ctx?.sessionManager?.getEntries?.() || [];
    currentMode = resolveSessionMode(entries, configuredDefaultMode);
    syncStatus(ctx);
  }

  pi.on("session_start", async (_event, ctx) => {
    configuredDefaultMode = getDefaultMode();
    hideStatus = getHideStatus();
    restoreSessionMode(ctx);
    if (currentMode === "on" && !getQuietStartup()) {
      ctx?.ui?.notify?.("Karen active: compatibility guard enabled.", "info");
    }
  });

  for (const eventName of ["session_tree", "session_switch", "session_branch"]) {
    pi.on(eventName, async (_event, ctx) => {
      restoreSessionMode(ctx);
    });
  }

  pi.on("agent_start", async (_event, ctx) => {
    isActive = true;
    syncStatus(ctx);
  });

  pi.on("agent_end", async (_event, ctx) => {
    isActive = false;
    syncStatus(ctx);
  });

  pi.on("before_agent_start", async (event) => {
    if (currentMode !== "on") {
      if (event?.systemPromptOptions?.sections) {
        delete event.systemPromptOptions.sections.karen;
      }
      return;
    }

    const instructions = getKarenInstructions();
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
}

export { DEFAULT_MODE, RUNTIME_MODES, getDefaultMode, writeDefaultMode };
