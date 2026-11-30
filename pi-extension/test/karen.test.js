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
  filterSkillBodyForMode,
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

  it("normalizes levels, maps 'on' to 'full', and rejects unknown values", () => {
    assert.equal(normalizeMode("mild"), "mild");
    assert.equal(normalizeMode(" FULL "), "full");
    assert.equal(normalizeMode("HOA"), "hoa");
    assert.equal(normalizeMode("on"), "full");
    assert.equal(normalizeMode("off"), "off");
    assert.equal(normalizeMode("manager"), null);
    assert.equal(normalizeMode(null), null);
  });

  it("resolves env > config file > default and preserves unrelated keys", () => {
    const cfgPath = getConfigPath();
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ hideStatus: true }), "utf8");

    assert.equal(writeDefaultMode("hoa"), "hoa");
    assert.equal(getDefaultMode(), "hoa");
    assert.equal(getHideStatus(), true);

    process.env.KAREN_DEFAULT_MODE = "mild";
    assert.equal(getDefaultMode(), "mild");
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
  it("switches to full (or configured active default) when off and shows status when active", () => {
    assert.deepEqual(parseKarenCommand("", "off", "off"), { type: "set-mode", mode: "full" });
    assert.deepEqual(parseKarenCommand("", "hoa", "off"), { type: "set-mode", mode: "hoa" });
    assert.deepEqual(parseKarenCommand("", "off", "mild"), { type: "status" });
  });

  it("parses levels, subcommands, and rejects invalid args", () => {
    assert.deepEqual(parseKarenCommand("mild"), { type: "set-mode", mode: "mild" });
    assert.deepEqual(parseKarenCommand("full"), { type: "set-mode", mode: "full" });
    assert.deepEqual(parseKarenCommand("hoa"), { type: "set-mode", mode: "hoa" });
    assert.deepEqual(parseKarenCommand("on"), { type: "set-mode", mode: "full" });
    assert.deepEqual(parseKarenCommand("off"), { type: "set-mode", mode: "off" });
    assert.deepEqual(parseKarenCommand("status"), { type: "status" });
    assert.deepEqual(parseKarenCommand("review src/api.ts"), { type: "review", args: "src/api.ts" });
    assert.deepEqual(parseKarenCommand("default hoa"), { type: "set-default", mode: "hoa" });
    assert.equal(parseKarenCommand("default bogus").type, "invalid");
    assert.equal(parseKarenCommand("hoa extra").type, "invalid");
    assert.equal(parseKarenCommand("unknown").type, "invalid");
  });

  it("completes arguments cleanly", () => {
    const all = completeKarenArgs("");
    assert.deepEqual(
      all.map((c) => c.value),
      ["off", "mild", "full", "hoa", "review", "status", "default off", "default mild", "default full", "default hoa"],
    );
    assert.deepEqual(
      completeKarenArgs("def").map((c) => c.value),
      ["default off", "default mild", "default full", "default hoa"],
    );
    assert.equal(completeKarenArgs("zzz"), null);
  });
});

describe("session state & instructions", () => {
  it("reads the latest karen-mode custom entry from branch", () => {
    const entries = [
      { type: "custom", customType: "karen-mode", data: { mode: "hoa" } },
      { type: "custom", customType: "other", data: { mode: "off" } },
      { type: "custom", customType: "karen-mode", data: { mode: "mild" } },
    ];
    assert.equal(resolveSessionMode(entries, "off"), "mild");
    assert.equal(resolveSessionMode([], "hoa"), "hoa");
  });

  it("loads SKILL.md without frontmatter and filters the Levels table to the active level", () => {
    const hoa = getKarenInstructions("hoa");
    assert.match(hoa, /^KAREN MODE ACTIVE - level: hoa\n\n# Karen/);
    assert.doesNotMatch(hoa, /argument-hint:/);
    assert.match(hoa, /\|\s*\*\*hoa\*\*\s*\|/);
    assert.doesNotMatch(hoa, /\|\s*\*\*mild\*\*\s*\|/);
    assert.doesNotMatch(hoa, /\|\s*\*\*full\*\*\s*\|/);

    const mild = getKarenInstructions("mild");
    assert.match(mild, /\|\s*\*\*mild\*\*\s*\|/);
    assert.doesNotMatch(mild, /\|\s*\*\*hoa\*\*\s*\|/);

    assert.equal(stripFrontmatter("---\nname: x\n---\n\nHello"), "Hello");
    assert.equal(filterSkillBodyForMode("| **mild** | a |\n| **hoa** | b |", "hoa"), "| **hoa** | b |");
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

  it("starts off silently, toggles levels cleanly, and injects sections.karen only when active", async () => {
    const h = createHarness();
    await h.emit("session_start");
    assert.equal(h.notifications.length, 0);
    assert.equal(h.statuses.get("karen"), undefined);

    const sections = { ponytail: "PONYTAIL", karen: "STALE" };
    await h.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.equal("karen" in sections, false);
    assert.equal(sections.ponytail, "PONYTAIL");

    await h.commands.get("karen").handler("hoa", h.ctx);
    assert.equal(h.appended.at(-1).data.mode, "hoa");
    assert.match(h.statuses.get("karen"), /karen: HOA/);

    await h.emit("before_agent_start", { systemPromptOptions: { sections } });
    assert.match(sections.karen, /KAREN MODE ACTIVE - level: hoa/);
    assert.match(sections.karen, /\*\*hoa\*\*/);
    assert.doesNotMatch(sections.karen, /\*\*mild\*\*/);
    assert.equal(sections.ponytail, "PONYTAIL");

    // Fallback for hosts without systemPromptOptions.sections
    const strOut = await h.emit("before_agent_start", { systemPrompt: "BASE" });
    assert.match(strOut.systemPrompt, /^BASE\n\nKAREN MODE ACTIVE - level: hoa/);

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
