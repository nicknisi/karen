import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  DEFAULT_MODE,
  getConfigPath,
  getDefaultMode,
  getHideStatus,
  getQuietStartup,
  isDeactivationCommand,
  normalizeMode,
  writeDefaultMode,
} from "../pi-extension/config.js";
import karenExtension, {
  MAX_BOUNCES,
  completeKarenArgs,
  filterSkillBodyForMode,
  getKarenInstructions,
  parseKarenCommand,
  resolveSessionMode,
  stripFrontmatter,
} from "../pi-extension/index.js";

let tempDir;
let savedEnv;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "karen-pi-test-"));
  savedEnv = {
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    KAREN_DEFAULT_MODE: process.env.KAREN_DEFAULT_MODE,
    KAREN_HIDE_STATUS: process.env.KAREN_HIDE_STATUS,
    KAREN_QUIET_STARTUP: process.env.KAREN_QUIET_STARTUP,
  };
  process.env.XDG_CONFIG_HOME = tempDir;
  delete process.env.KAREN_DEFAULT_MODE;
  delete process.env.KAREN_HIDE_STATUS;
  delete process.env.KAREN_QUIET_STARTUP;
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function createHarness(entries = [], deps = {}) {
  const commands = new Map();
  const handlers = new Map();
  const appended = [];
  const notifications = [];
  const statuses = new Map();

  const pi = {
    registerCommand: (name, def) => commands.set(name, def),
    on: (event, fn) => {
      const list = handlers.get(event) || [];
      list.push(fn);
      handlers.set(event, list);
    },
    appendEntry: (customType, data) => appended.push({ type: "custom", customType, data }),
  };

  const ctx = {
    cwd: tempDir,
    isIdle: () => true,
    sessionManager: { getBranch: () => entries },
    ui: {
      theme: { fg: (_role, text) => text },
      setStatus: (key, val) => statuses.set(key, val),
      notify: (msg, level) => notifications.push({ msg, level }),
    },
  };

  karenExtension(pi, { getDiffTextAsync: async () => "", ...deps });

  async function emit(name, event = {}, c = ctx) {
    let last;
    for (const fn of handlers.get(name) || []) {
      last = await fn(event, c);
    }
    return last;
  }

  return { commands, appended, notifications, statuses, ctx, emit };
}

describe("config & commands", () => {
  it("defaults to off, normalizes levels, and refuses to wipe corrupted config.json", () => {
    assert.equal(DEFAULT_MODE, "off");
    assert.equal(getDefaultMode(), "off");
    assert.equal(normalizeMode("mild"), "mild");
    assert.equal(normalizeMode("full"), "full");
    assert.equal(normalizeMode("hoa"), "hoa");
    assert.equal(normalizeMode("on"), "full");
    assert.equal(normalizeMode("off"), "off");
    assert.equal(normalizeMode("invalid"), null);

    const cfgPath = getConfigPath();
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, "{ bad json", "utf8");
    assert.throws(() => writeDefaultMode("hoa"));
    assert.equal(fs.readFileSync(cfgPath, "utf8"), "{ bad json");

    fs.writeFileSync(cfgPath, JSON.stringify({ hideStatus: true }), "utf8");
    assert.equal(writeDefaultMode("hoa"), "hoa");
    assert.equal(getDefaultMode(), "hoa");
    assert.equal(getHideStatus(), true);
    process.env.KAREN_QUIET_STARTUP = "1";
    assert.equal(getQuietStartup(), true);
  });

  it("parses commands, completions, deactivation, and filters SKILL.md levels", () => {
    assert.deepEqual(parseKarenCommand("", "off", "off"), { type: "set-mode", mode: "full" });
    assert.deepEqual(parseKarenCommand("hoa"), { type: "set-mode", mode: "hoa" });
    assert.deepEqual(parseKarenCommand("check main..HEAD"), { type: "check", baseRef: "main..HEAD" });
    assert.deepEqual(parseKarenCommand("default full"), { type: "set-default", mode: "full" });
    assert.equal(parseKarenCommand("bogus").type, "invalid");
    assert.ok(completeKarenArgs("c").some((x) => x.value === "check"));
    assert.equal(isDeactivationCommand("stop karen!"), true);
    assert.equal(isDeactivationCommand("please stop karen later"), false);

    const hoa = getKarenInstructions("hoa");
    assert.match(hoa, /^KAREN RECEIPT GATE ACTIVE - level: hoa/);
    assert.match(hoa, /\|\s*\*\*hoa\*\*\s*\|/);
    assert.doesNotMatch(hoa, /\|\s*\*\*mild\*\*\s*\|/);
    assert.equal(stripFrontmatter("---\na: 1\n---\n\nHi"), "Hi");
    assert.equal(filterSkillBodyForMode("| **mild** | a |\n| **hoa** | b |", "hoa"), "| **hoa** | b |");
    assert.equal(resolveSessionMode([{ type: "custom", customType: "karen-mode", data: { mode: "hoa" } }], "off"), "hoa");
  });
});

describe("Pi agent_before_settle completion gate", () => {
  it("bounces stale checks in full mode, respects max bounce cap, and lets clean re-run settle", async () => {
    const h = createHarness();
    await h.emit("session_start");
    await h.commands.get("karen").handler("full", h.ctx);
    assert.equal(MAX_BOUNCES.full, 1);

    // Turn 1: agent runs npm test (passes), THEN edits src/auth.js -> STALE!
    await h.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
    await h.emit("tool_execution_start", { toolCallId: "t1", toolName: "bash", args: { command: "npm test" } });
    await h.emit("tool_execution_end", { toolCallId: "t1", toolName: "bash", isError: false });
    await h.emit("tool_execution_start", { toolCallId: "t2", toolName: "edit", args: { path: "src/auth.js" } });
    await h.emit("tool_execution_end", { toolCallId: "t2", toolName: "edit", isError: false });
    await h.emit("message_end", { message: { role: "assistant", content: "Fixed auth, tests pass." } });

    const bounce1 = await h.emit("agent_before_settle", { entries: [] });
    assert.equal(bounce1.continue, true);
    assert.equal(bounce1.entries.length, 1);
    assert.equal(bounce1.entries[0].customType, "karen-receipt-gate");
    assert.match(bounce1.entries[0].content, /\[stale-check\]/);

    // Continuation: agent re-runs npm test and passes -> settles cleanly!
    await h.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
    await h.emit("tool_execution_start", { toolCallId: "t3", toolName: "bash", args: { command: "npm test" } });
    await h.emit("tool_execution_end", { toolCallId: "t3", toolName: "bash", isError: false });
    await h.emit("message_end", { message: { role: "assistant", content: "Re-ran npm test; all tests pass." } });

    const settle = await h.emit("agent_before_settle", { entries: [] });
    assert.equal(settle, undefined);
    assert.match(h.statuses.get("karen"), /receipt ok/);
    await h.emit("agent_settled");
  });

  it("never loops infinitely: stops bouncing after MAX_BOUNCES and notifies user", async () => {
    const h = createHarness();
    await h.emit("session_start");
    await h.commands.get("karen").handler("full", h.ctx);

    await h.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
    await h.emit("tool_execution_start", { toolCallId: "t1", toolName: "edit", args: { path: "src/a.js" } });
    await h.emit("tool_execution_end", { toolCallId: "t1", toolName: "edit", isError: false });
    await h.emit("message_end", { message: { role: "assistant", content: "All tests pass!" } });

    // Bounce #1 allowed (1/1)
    const b1 = await h.emit("agent_before_settle", { entries: [] });
    assert.equal(b1.continue, true);

    // Agent refuses to run tests and claims pass again -> bounce cap reached, settles + warns user!
    await h.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
    await h.emit("message_end", { message: { role: "assistant", content: "Trust me, tests pass." } });
    const b2 = await h.emit("agent_before_settle", { entries: [] });
    assert.equal(b2, undefined);
    assert.equal(h.notifications.at(-1).level, "warning");
    assert.match(h.notifications.at(-1).msg, /\[unverified-claim\]/);
  });

  it("mild mode warns without bouncing, ignores pre-existing dirty cheats, and hoa catches new weakened tests", async () => {
    const cheatDiff = [
      "diff --git a/test/a.test.js b/test/a.test.js",
      "--- a/test/a.test.js",
      "+++ b/test/a.test.js",
      "@@ -1,3 +1,3 @@",
      "-it('works', () => {",
      "+it.skip('works', () => {",
    ].join("\n");

    let currentDiff = "";
    const h = createHarness([], { getDiffTextAsync: async () => currentDiff });
    await h.emit("session_start");
    await h.commands.get("karen").handler("mild", h.ctx);

    await h.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
    await h.emit("tool_execution_start", { toolCallId: "t1", toolName: "edit", args: { path: "test/a.test.js" } });
    currentDiff = cheatDiff;
    await h.emit("tool_execution_end", { toolCallId: "t1", toolName: "edit", isError: false });
    await h.emit("message_end", { message: { role: "assistant", content: "Done." } });

    const mildRes = await h.emit("agent_before_settle", { entries: [] });
    assert.equal(mildRes, undefined);
    assert.match(h.notifications.at(-1).msg, /\[weakened-test\]/);

    // /karen-check one-shot command catches weakened test deterministically
    await h.commands.get("karen-check").handler("", h.ctx);
    assert.match(h.notifications.at(-1).msg, /added \.skip/);

    // Next fresh turn starts with cheatDiff ALREADY present -> must NOT blame this new turn for pre-existing dirt!
    await h.emit("agent_settled");
    await h.commands.get("karen").handler("full", h.ctx);
    await h.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
    await h.emit("tool_execution_start", { toolCallId: "t2", toolName: "edit", args: { path: "src/b.js" } });
    await h.emit("tool_execution_end", { toolCallId: "t2", toolName: "edit", isError: false });
    await h.emit("tool_execution_start", { toolCallId: "t3", toolName: "bash", args: { command: "npm test" } });
    await h.emit("tool_execution_end", { toolCallId: "t3", toolName: "bash", isError: false });
    await h.emit("message_end", { message: { role: "assistant", content: "Updated src/b.js and tests pass." } });
    const cleanOnDirtyTree = await h.emit("agent_before_settle", { entries: [] });
    assert.equal(cleanOnDirtyTree, undefined);

    // Standalone "stop karen" consumes prompt and turns off
    const res = await h.emit("input", { text: "stop karen", source: "user" });
    assert.deepEqual(res, { action: "handled" });
    assert.equal(h.statuses.get("karen"), undefined);
  });

  it("shows async blast-radius nudge on agent_settled when off and clears it when turned on", async () => {
    const h = createHarness([], {
      analyzeBlastRadiusAsync: async () => ({
        hasDiff: true,
        diffError: false,
        changedFiles: ["src/timeout.js"],
        callerHits: [{ kind: "untouched-callers", symbol: "resolveTimeout", count: 3, files: ["a.js", "b.js", "c.js"], summary: "resolveTimeout: 3 untouched callers" }],
        badge: "karen: 3 untouched callers (/karen-check)",
        elapsedMs: 12,
      }),
    });

    await h.emit("session_start");
    assert.equal(h.statuses.get("karen"), undefined);

    await h.emit("agent_settled");
    await new Promise((r) => setTimeout(r, 15));
    assert.match(h.statuses.get("karen"), /3 untouched callers/);

    await h.commands.get("karen").handler("full", h.ctx);
    assert.match(h.statuses.get("karen"), /karen: FULL/);
  });
});
