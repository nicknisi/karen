#!/usr/bin/env node
// Claude Code Stop hook for Karen ("Show Me the Receipt").
// Validated against real Claude Code ~/.claude/projects/*/*.jsonl schema:
// - Filters strictly to top-level `type === "user"` and `type === "assistant"`
//   (ignoring `api-request-blob`, `file-history-snapshot`, `cost-state`, etc.)
// - Skips `isMeta: true` and `isSidechain: true` user records when locating the turn boundary
// - Tracks Edit, Write, MultiEdit, NotebookEdit, and Bash tool calls + tool results

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { getDiffText } from "../core/git.js";
import { auditReceipt, formatBouncePrompt, isVerificationCommand } from "../core/receipt.js";
import { getDefaultMode } from "../pi-extension/config.js";

function extractText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

function isConversationRecord(rec) {
  if (!rec || typeof rec !== "object") return false;
  // Real Claude Code JSONL includes non-conversation blobs (`api-request-blob`, `cost-state`, etc.)
  // whose nested `message.role` can still be "user"/"assistant". Require explicit type when present.
  if (rec.type !== undefined) {
    return rec.type === "user" || rec.type === "assistant";
  }
  const role = rec.message?.role;
  return role === "user" || role === "assistant";
}

function isRealUserTurnStart(rec) {
  if (rec.isMeta === true || rec.isSidechain === true) return false;
  const msg = rec.message || rec;
  if (msg?.role !== "user") return false;
  if (typeof msg.content === "string") return msg.content.trim().length > 0;
  if (Array.isArray(msg.content)) {
    const isToolResultOnly = msg.content.length > 0 && msg.content.every((b) => b?.type === "tool_result");
    return !isToolResultOnly && msg.content.length > 0;
  }
  return false;
}

export function parseClaudeTranscriptTurn(jsonlText) {
  const lines = String(jsonlText || "").split(/\r?\n/).filter((l) => l.trim());
  const records = [];
  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      if (isConversationRecord(rec)) records.push(rec);
    } catch {}
  }

  let startIdx = 0;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (isRealUserTurnStart(records[i])) {
      startIdx = i;
      break;
    }
  }

  const toolCalls = new Map();
  let seq = 0;
  const edits = [];
  const checks = [];
  let finalReply = "";

  for (let i = startIdx; i < records.length; i += 1) {
    if (records[i].isSidechain === true) continue;
    const msg = records[i].message || records[i];
    if (!msg) continue;

    if (msg.role === "assistant") {
      const txt = extractText(msg.content);
      if (txt.trim()) finalReply = txt;
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block?.type === "tool_use" && block.id) {
            toolCalls.set(block.id, {
              name: String(block.name || "").toLowerCase(),
              input: block.input || {},
            });
          }
        }
      }
    } else if (msg.role === "user" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type !== "tool_result" || !block.tool_use_id) continue;
        const call = toolCalls.get(block.tool_use_id);
        if (!call) continue;
        const isErr = Boolean(block.is_error);

        if (call.name === "edit" || call.name === "write" || call.name === "multiedit" || call.name === "notebookedit") {
          const p = call.input?.file_path || call.input?.notebook_path || call.input?.path;
          if (!isErr && typeof p === "string" && p.trim()) {
            edits.push({ seq: ++seq, path: p.trim() });
          }
        } else if (call.name === "bash") {
          const cmd = call.input?.command;
          if (typeof cmd === "string" && isVerificationCommand(cmd)) {
            checks.push({
              seq: ++seq,
              command: cmd.trim(),
              passed: !isErr,
              isVerification: true,
            });
          }
        }
      }
    }
  }

  return { edits, checks, finalReply };
}

export function evaluateStopHookInput(payload, opts = {}) {
  const mode = opts.mode || getDefaultMode();
  if (!mode || mode === "off" || mode === "mild") {
    return { allow: true };
  }
  if (payload?.stop_hook_active) {
    return { allow: true };
  }

  const transcriptPath = payload?.transcript_path;
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { allow: true };
  }

  const turn = parseClaudeTranscriptTurn(fs.readFileSync(transcriptPath, "utf8"));
  if (!turn.edits.length && !turn.checks.length) {
    return { allow: true };
  }

  const diffText =
    typeof opts.diffText === "string"
      ? opts.diffText
      : getDiffText(payload?.cwd || process.cwd()) || "";

  const audit = auditReceipt({
    edits: turn.edits,
    checks: turn.checks,
    finalReply: turn.finalReply,
    diffText,
    level: mode,
  });

  if (audit.ok) return { allow: true };

  return {
    allow: false,
    output: {
      decision: "block",
      reason: formatBouncePrompt(audit.violations, mode),
    },
  };
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { data += chunk; });
    process.stdin.on("end", () => resolve(data));
  });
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
  readStdin()
    .then((raw) => {
      if (!raw.trim()) return;
      const payload = JSON.parse(raw);
      const res = evaluateStopHookInput(payload);
      if (!res.allow && res.output) {
        process.stdout.write(`${JSON.stringify(res.output)}\n`);
      }
    })
    .catch(() => {
      // Fail open on unexpected hook read errors so Claude Code is never wedged.
    });
}
