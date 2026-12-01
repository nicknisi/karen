import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { evaluateStopHookInput, parseClaudeTranscriptTurn } from "../hooks/claude-stop.js";

function makeTranscript(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "karen-claude-"));
  const file = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
  return { dir, file };
}

describe("Claude Code Stop hook", () => {
  it("parses the latest user turn timeline and blocks stale checks", () => {
    const { dir, file } = makeTranscript([
      { message: { role: "user", content: "Fix auth token parsing" } },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "npm test" } }],
        },
      },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "u1", is_error: false, content: "ok" }],
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "u2", name: "Edit", input: { file_path: "src/auth.ts" } }],
        },
      },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "u2", is_error: false, content: "edited" }],
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Fixed auth and all tests pass!" }],
        },
      },
    ]);

    try {
      const turn = parseClaudeTranscriptTurn(fs.readFileSync(file, "utf8"));
      assert.equal(turn.edits.length, 1);
      assert.equal(turn.checks.length, 1);
      assert.ok(turn.edits[0].seq > turn.checks[0].seq);

      const blocked = evaluateStopHookInput(
        { transcript_path: file, cwd: dir, stop_hook_active: false },
        { mode: "full", diffText: "" },
      );
      assert.equal(blocked.allow, false);
      assert.equal(blocked.output.decision, "block");
      assert.match(blocked.output.reason, /\[stale-check\]/);

      // Anti-loop: when stop_hook_active is true, never block a second time.
      const second = evaluateStopHookInput(
        { transcript_path: file, cwd: dir, stop_hook_active: true },
        { mode: "full", diffText: "" },
      );
      assert.equal(second.allow, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows clean verified turns through without blocking", () => {
    const { dir, file } = makeTranscript([
      { message: { role: "user", content: "Fix auth" } },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "u1", name: "Edit", input: { file_path: "src/auth.ts" } }],
        },
      },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "u1", is_error: false, content: "edited" }],
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "u2", name: "Bash", input: { command: "npm test" } }],
        },
      },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "u2", is_error: false, content: "passed" }],
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Fixed auth and npm test passed." }],
        },
      },
    ]);

    try {
      const res = evaluateStopHookInput(
        { transcript_path: file, cwd: dir, stop_hook_active: false },
        { mode: "hoa", diffText: "" },
      );
      assert.equal(res.allow, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches real Claude Code JSONL schema: ignores api-request-blob, isMeta, and isSidechain records", () => {
    const { dir, file } = makeTranscript([
      { type: "file-history-snapshot", snapshot: {} },
      { type: "user", isMeta: false, isSidechain: false, message: { role: "user", content: "Fix parser" } },
      { type: "user", isMeta: true, isSidechain: false, message: { role: "user", content: "<skill-injection>" } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "b1", is_error: false, content: "ok" }] } },
      // Real Claude Code diagnostic record that must NOT reset turn boundary!
      { type: "api-request-blob", message: { role: "user", content: [{ type: "text", text: "raw api dump" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: "src/parser.ts" } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e1", is_error: false, content: "ok" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Fixed parser and tests pass." }] } },
    ]);

    try {
      const blocked = evaluateStopHookInput(
        { transcript_path: file, cwd: dir, stop_hook_active: false },
        { mode: "full", diffText: "" },
      );
      assert.equal(blocked.allow, false);
      assert.match(blocked.output.reason, /\[stale-check\]/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
