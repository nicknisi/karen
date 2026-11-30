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
} from "../config.js";
import karenExtension, {
  completeKarenArgs,
  getKarenInstructions,
  parseKarenCommand,
  resolveSessionMode,
  stripFrontmatter,
} from "../index.js";

let tempDir;
let savedEnv;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "karen-test-"));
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

describe("config", () => {
  it("defaults to off", () => {
    assert.equal(DEFAULT_MODE, "off");
    assert.equal(getDefaultMode(), "off");
  });

  it("normalizes modes and rejects unknown values", () => {
    assert.equal(normalizeMode(" ON "), "on");
    assert.equal(normalizeMode("off"), "off");
    assert.equal(normalizeMode("hoa"), null);
    assert.equal(normalizeMode(null), null);
  });

  it("resolves env > config file > default and preserves unrelated keys", () => {
    const cfgPath = getConfigPath();
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ hideStatus: true }), "utf8");

    assert.equal(writeDefaultMode("on"), "on");
    assert.equal(getDefaultMode(), "on");
    assert.equal(getHideStatus(), true);

    process.env.KAREN_DEFAULT_MODE = "off";
    assert.equal(getDefaultMode(), "off");
    assert.equal(writeDefaultMode("invalid"), null);
  });

  it("parses boolean env flags for hideStatus and quietStartup", () => {
    process.env.KAREN_HIDE_STATUS = "1";
    process.env.KAREN_QUIET_STARTUP = "true";
    assert.equal(getHideStatus(), true);
    assert.equal(getQuietStartup(), true);

    process.env.KAREN_HIDE_STATUS = "0";
    process.env.KAREN_QUIET_STARTUP = "false";
    assert.equal(getHideStatus(), false);
    assert.equal(getQuietStartup(), false);
  });

  it("matches standalone deactivation commands only", () => {
    assert.equal(isDeactivationCommand("stop karen"), true);
    assert.equal(isDeactivationCommand("  STOP KAREN!! "), true);
    assert.equal(isDeactivationCommand("add a stop karen button"), false);
    assert.equal(isDeactivationCommand("don't stop karen"), false);
  });
});

describe("command parsing & completions", () => {
  it("toggles on when off and shows status when already on", () => {
    assert.deepEqual(parseKarenCommand("", "off", "off"), { type: "set-mode", mode: "on" });
    assert.deepEqual(parseKarenCommand("", "off", "on"), { type: "status" });
  });

  it("parses subcommands and rejects invalid args", () => {
    assert.deepEqual(parseKarenCommand("on"), { type: "set-mode", mode: "on" });
    assert.deepEqual(parseKarenCommand("off"), { type: "set-mode", mode: "off" });
    assert.deepEqual(parseKarenCommand("status"), { type: "status" });
    assert.deepEqual(parseKarenCommand("review src/api.ts"), { type: "review", args: "src/api.ts" });
    assert.deepEqual(parseKarenCommand("default on"), { type: "set-default", mode: "on" });
    assert.equal(parseKarenCommand("default hoa").type, "invalid");
    assert.equal(parseKarenCommand("on extra").type, "invalid");
    assert.equal(parseKarenCommand("unknown").type, "invalid");
  });

  it("completes arguments cleanly", () => {
    const all = completeKarenArgs("");
    assert.deepEqual(
      all.map((c) => c.value),
      ["off", "on", "review", "status", "default off", "default on"],
    );
    assert.deepEqual(
      completeKarenArgs("def").map((c) => c.value),
      ["default off", "default on"],
    );
    assert.equal(completeKarenArgs("zzz"), null);
  });
});

describe("session state & instructions", () => {
  it("reads the latest karen-mode custom entry from branch", () => {
    const entries = [
      { type: "custom", customType: "karen-mode", data: { mode: "on" } },
      { type: "custom", customType: "other", data: { mode: "off" } },
      { type: "custom", customType: "karen-mode", data: { mode: "off" } },
    ];
    assert.equal(resolveSessionMode(entries, "on"), "off");
    assert.equal(resolveSessionMode([], "on"), "on");
  });

  it("loads SKILL.md without YAML frontmatter", () => {
    const instructions = getKarenInstructions();
    assert.match(instructions, /^KAREN MODE ACTIVE\n\n# Karen/);
    assert.doesNotMatch(instructions, /argument-hint:/);
    assert.match(instructions, /Ownership is not authorization/);
    assert.equal(stripFrontmatter("---\nname: x\n---\n\nHello"), "Hello");
  });
});

describe("extension lifecycle", () => {
  function createHarness(entries = []) {
    const commands = new Map();
    const handlers = new Map();
    const appended = [];
    const sent = [];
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
      sendUserMessage: (msg, opts) => sent.push({ msg, opts }),
    };

    const ctx = {
      isIdle: () => true,
      sessionManager: { getBranch: () => entries },
      ui: {
        theme: { fg: (_role, text) => text },
        setStatus: (key, val) => statuses.set(key, val),
        notify: (msg, level) => notifications.push({ msg, level }),
      },
    };

    karenExtension(pi);

    async function emit(name, event = {}, c = ctx) {
      let last;
      for (const fn of handlers.get(name) || []) {
        last = await fn(event, c);
      }
      return last;
    }

    return { commands, appended, sent, notifications, statuses, ctx, emit };
  }

  it("starts off silently and injects sections.karen only when on", async () => {
    const h = createHarness();
    await h.emit("session_start");
    assert.equal(h.notifications.length, 0);
    assert.equal(h.statuses.get("karen"), undefined);

    const sections = { ponytail: "PONYTAIL", karen: "STALE" };
    await h.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.equal("karen" in sections, false);
    assert.equal(sections.ponytail, "PONYTAIL");

    await h.commands.get("karen").handler("on", h.ctx);
    assert.equal(h.appended.at(-1).data.mode, "on");
    assert.match(h.statuses.get("karen"), /karen: ON/);

    await h.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections.karen, /KAREN MODE ACTIVE/);
    assert.equal(sections.ponytail, "PONYTAIL");

    // Fallback for hosts without systemPromptOptions.sections
    const strOut = await h.emit("before_agent_start", { systemPrompt: "BASE" });
    assert.match(strOut.systemPrompt, /^BASE\n\nKAREN MODE ACTIVE/);

    const arrOut = await h.emit("before_agent_start", { systemPrompt: ["BASE"] });
    assert.equal(arrOut.systemPrompt.length, 2);

    // Standalone deactivation turns it off and cleans up section
    await h.emit("input", { text: "stop karen", source: "user" });
    assert.equal(h.statuses.get("karen"), undefined);
    await h.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.equal("karen" in sections, false);
  });

  it("dispatches /karen-review with template expansion and follow-up when busy", async () => {
    const h = createHarness();
    await h.commands.get("karen-review").handler("", h.ctx);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].opts.expandPromptTemplates, true);
    assert.equal(h.sent[0].opts.deliverAs, undefined);
    assert.match(h.sent[0].msg, /^\/skill:karen /);

    h.ctx.isIdle = () => false;
    await h.commands.get("karen").handler("review HEAD~1", h.ctx);
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1].opts.deliverAs, "followUp");
    assert.match(h.sent[1].msg, /HEAD~1/);
  });
});
