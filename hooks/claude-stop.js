#!/usr/bin/env node
// Claude Code Stop hook for Karen ("Show Me the Receipt").
// Reads Stop hook JSON from stdin ({ transcript_path, cwd, stop_hook_active }),
// reconstructs the current turn's edit/check timeline from the JSONL transcript,
// runs core/receipt.js, and blocks premature completion once when receipts fail.

import fs from "node:fs";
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

export function parseClaudeTranscriptTurn(jsonlText) {
  const lines = String(jsonlText || "").split(/\r?\n/).filter((l) => l.trim());
  const records = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {}
  }

  // Locate the last genuine user text message (not a tool_result block).
  let startIdx = 0;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    const msg = rec?.message || rec;
    if (msg?.role !== "user") continue;
    const isToolResultOnly =
      Array.isArray(msg.content) &&
      msg.content.length > 0 &&
      msg.content.every((b) => b?.type === "tool_result");
    if (!isToolResultOnly) {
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
    const msg = records[i]?.message || records[i];
    if (!msg || !Array.isArray(msg.content)) {
      if (msg?.role === "assistant" && typeof msg.content === "string" && msg.content.trim()) {
        finalReply = msg.content;
      }
      continue;
    }

    if (msg.role === "assistant") {
      const txt = extractText(msg.content);
      if (txt.trim()) finalReply = txt;
      for (const block of msg.content) {
        if (block?.type === "tool_use" && block.id) {
          toolCalls.set(block.id, {
            name: String(block.name || "").toLowerCase(),
            input: block.input || {},
          });
        }
      }
    } else if (msg.role === "user") {
      for (const block of msg.content) {
        if (block?.type !== "tool_result" || !block.tool_use_id) continue;
        const call = toolCalls.get(block.tool_use_id);
        if (!call) continue;
        const isErr = Boolean(block.is_error);

        if (call.name === "edit" || call.name === "write" || call.name === "multiedit") {
          const p = call.input?.file_path || call.input?.path;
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
  // Built-in anti-loop guard: never block twice on Claude Code Stop retries.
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

if (import.meta.url === `file://${process.argv[1]}`) {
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
      // Never crash Claude Code on hook read errors; fail open cleanly.
    });
}
