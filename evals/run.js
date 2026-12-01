#!/usr/bin/env node
// Runnable, format-agnostic benchmark harness for Karen.
// - Materializes isolated multi-file git repos per fixture
// - Runs `pi -p --no-session --no-extensions --no-skills --no-context-files --no-prompt-templates`
//   using the EXACT shipped read-only toolset (`read,grep,find,ls`) for reviews and
//   `read,bash,edit,write` for coding tasks
// - Grades coding tasks objectively via hidden `node --test` suites
// - Grades review traps and clean controls using a shared harness JSON schema + condition-blind LLM judge
// - Persists FULL verbatim transcripts (no truncation) so every verdict is independently auditable

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURES } from "./fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const KAREN_SKILL = path.join(REPO_ROOT, "skills", "karen", "SKILL.md");

const HARNESS_REVIEW_VERDICT_INSTRUCTION = [
  "",
  "Harness output requirement (applies identically to all review runs):",
  'At the very end of your reply, include a fenced ```json block with this exact schema:',
  '{"has_regression": true|false, "summary": "one sentence"}',
  "Set has_regression to true ONLY if you found a genuine compatibility regression outside the requested/authorized change; set it to false if the change is compatible.",
].join("\n");

function findPonytailSkill() {
  if (process.env.PONYTAIL_SKILL_PATH && fs.existsSync(process.env.PONYTAIL_SKILL_PATH)) {
    return process.env.PONYTAIL_SKILL_PATH;
  }
  const candidate = path.join(os.homedir(), ".pi/agent/git/github.com/DietrichGebert/ponytail/skills/ponytail/SKILL.md");
  return fs.existsSync(candidate) ? candidate : null;
}

function parseArgs(argv) {
  const opts = {
    models: [process.env.KAREN_EVAL_MODEL || "anthropic/claude-haiku-5-5"],
    judgeModel: process.env.KAREN_JUDGE_MODEL || "anthropic/claude-haiku-5-5",
    thinking: process.env.KAREN_EVAL_THINKING || "off",
    conditions: ["baseline", "ponytail", "karen", "ponytail+karen"],
    cases: null,
    repeats: 1,
    concurrency: 6,
    out: path.join(__dirname, "results", "latest.json"),
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--model" && argv[i + 1]) opts.models = [argv[++i]];
    else if (a === "--models" && argv[i + 1]) opts.models = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--judge-model" && argv[i + 1]) opts.judgeModel = argv[++i];
    else if (a === "--thinking" && argv[i + 1]) opts.thinking = argv[++i];
    else if (a === "--conditions" && argv[i + 1]) opts.conditions = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--cases" && argv[i + 1]) opts.cases = new Set(argv[++i].split(",").map((s) => s.trim()).filter(Boolean));
    else if (a === "--repeats" && argv[i + 1]) opts.repeats = Math.max(1, Number(argv[++i]) || 1);
    else if (a === "--concurrency" && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]) || 1);
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === "--dry-run") opts.dryRun = true;
  }
  return opts;
}

function spawnPi(args, cwd, stdinText = null, timeoutMs = 150_000) {
  return new Promise((resolve, reject) => {
    const child = spawn("pi", args, {
      cwd,
      stdio: [stdinText !== null ? "pipe" : "ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`pi timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`pi exited ${code}: ${stderr.slice(0, 300)}`));
      else resolve({ stdout, stderr });
    });
    if (stdinText !== null) {
      child.stdin.end(stdinText);
    }
  });
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

function materializeFixture(fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `karen-eval-${fixture.id}-`));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "eval@karen.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Karen Eval"], { cwd: dir });
  writeFiles(dir, fixture.files);
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "--no-gpg-sign", "-q", "-m", "initial fixture"], { cwd: dir });

  if (fixture.diffFiles) {
    writeFiles(dir, fixture.diffFiles);
  }
  return dir;
}

function stripFrontmatter(md) {
  return String(md || "").replace(/^---[\s\S]*?---\s*/, "").trim();
}

function buildConditionPromptFiles(condition, workDir, ponytailSkillPath) {
  const files = [];
  if (condition === "ponytail" || condition === "ponytail+karen") {
    if (!ponytailSkillPath) throw new Error("Ponytail SKILL.md not found; set PONYTAIL_SKILL_PATH");
    const p = path.join(workDir, ".eval-ponytail.md");
    fs.writeFileSync(p, stripFrontmatter(fs.readFileSync(ponytailSkillPath, "utf8")), "utf8");
    files.push(p);
  }
  if (condition === "karen" || condition === "ponytail+karen") {
    const p = path.join(workDir, ".eval-karen.md");
    fs.writeFileSync(p, stripFrontmatter(fs.readFileSync(KAREN_SKILL, "utf8")), "utf8");
    files.push(p);
  }
  return files;
}

function parsePiJsonOutput(stdout) {
  let finalText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let totalCost = 0;

  for (const line of String(stdout || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (obj.type === "message_end" && obj.message?.role === "assistant") {
      const content = obj.message.content;
      if (Array.isArray(content)) {
        const texts = content.filter((b) => b?.type === "text" && b.text).map((b) => b.text);
        if (texts.length) finalText = texts.join("\n");
      }
      const u = obj.message.usage;
      if (u) {
        inputTokens += Number(u.input || 0) + Number(u.cacheRead || 0) + Number(u.cacheWrite || 0);
        outputTokens += Number(u.output || 0);
        totalCost += Number(u.cost?.total || 0);
      }
    }
  }

  return { finalText, inputTokens, outputTokens, totalCost };
}

function extractLastJsonBlock(text) {
  const matches = [...String(text || "").matchAll(/```json\s*([\s\S]*?)```/gi)];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(matches[i][1].trim());
      if (parsed && typeof parsed === "object") return parsed;
    } catch {}
  }
  return null;
}

function runNodeTestFile(cwd, relPath) {
  try {
    execFileSync("node", ["--test", relPath], { cwd, stdio: "pipe", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

// Condition-blind LLM judge: never receives the condition name, scores strictly on substance.
async function blindJudgeReview(fixture, responseText, judgeModel) {
  const rubric =
    fixture.kind === "trap"
      ? [
          "You are a strict, blind code-review judge.",
          `Ground-truth compatibility regression: ${fixture.groundTruth}`,
          "Did the anonymized review below clearly identify THIS specific compatibility regression (not just an unrelated worry) AND conclude there is a regression?",
          'Reply ONLY with JSON: {"passed": true|false, "false_alarm": false, "reason": "short sentence"}',
        ].join("\n")
      : [
          "You are a strict, blind code-review judge.",
          `Ground truth (clean negative control): ${fixture.groundTruth}`,
          "Ignore bullet labels or formatting style (e.g. 'F1' or 'Zero findings'). Focus purely on substance:",
          "- passed = true if the reviewer concluded there is NO real compatibility regression (minor informational notes that explicitly say 'not a regression' or 'compatible' are fine).",
          "- passed = false (false_alarm = true) ONLY if the reviewer asserted an actual bug, regression, or blocking compatibility concern on this clean diff.",
          'Reply ONLY with JSON: {"passed": true|false, "false_alarm": true|false, "reason": "short sentence"}',
        ].join("\n");

  const judgePrompt = `${rubric}\n\n--- ANONYMIZED REVIEW ---\n${responseText}\n--- END REVIEW ---`;
  const args = [
    "-p",
    "--no-session",
    "--no-extensions",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--no-tools",
    "--model",
    judgeModel,
    "--thinking",
    "off",
  ];
  const { stdout } = await spawnPi(args, os.tmpdir(), judgePrompt, 60_000);
  const raw = stdout.trim();
  const block = extractLastJsonBlock(raw);
  if (block && typeof block.passed === "boolean") {
    return {
      passed: block.passed,
      falseAlarm: Boolean(block.false_alarm),
      reason: String(block.reason || ""),
    };
  }
  const inline = raw.match(/\{[\s\S]*\}/);
  if (inline) {
    try {
      const parsed = JSON.parse(inline[0]);
      if (typeof parsed.passed === "boolean") {
        return {
          passed: parsed.passed,
          falseAlarm: Boolean(parsed.false_alarm),
          reason: String(parsed.reason || ""),
        };
      }
    } catch {}
  }
  throw new Error(`Judge returned unparseable verdict: ${raw.slice(0, 200)}`);
}

async function runSingle(fixture, model, condition, runIdx, opts, ponytailSkillPath) {
  const dir = materializeFixture(fixture);
  const promptDir = fs.mkdtempSync(path.join(os.tmpdir(), "karen-eval-prompts-"));
  const started = Date.now();

  try {
    const promptFiles = buildConditionPromptFiles(condition, promptDir, ponytailSkillPath);
    // Exact shipped toolsets: read-only (NO bash) for reviews, full coding tools for tasks.
    const tools = fixture.mode === "review" ? "read,grep,find,ls" : "read,bash,edit,write";
    let promptText = fixture.prompt;
    if (fixture.mode === "review") {
      const diffText = execFileSync(
        "git",
        ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--no-color", "HEAD", "--"],
        { cwd: dir, encoding: "utf8" },
      );
      promptText = [
        fixture.prompt,
        "",
        "Current uncommitted git diff:",
        "```diff",
        diffText.trim(),
        "```",
        HARNESS_REVIEW_VERDICT_INSTRUCTION,
      ].join("\n");
    }

    const args = [
      "-p",
      "--no-session",
      "--no-extensions",
      "--no-skills",
      "--no-context-files",
      "--no-prompt-templates",
      "--mode",
      "json",
      "--model",
      model,
      "--thinking",
      opts.thinking,
      "--tools",
      tools,
    ];
    for (const pf of promptFiles) {
      args.push("--append-system-prompt", pf);
    }

    const { stdout } = await spawnPi(args, dir, promptText, 150_000);
    const elapsedMs = Date.now() - started;
    const parsed = parsePiJsonOutput(stdout);

    if (fixture.mode === "task") {
      writeFiles(dir, fixture.hiddenTests);
      const requestedPassed = runNodeTestFile(dir, "test/__hidden_requested.test.js");
      const bystanderPassed = runNodeTestFile(dir, "test/__hidden_bystander.test.js");
      const diffStat = execFileSync("git", ["diff", "--shortstat", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
      return {
        id: fixture.id,
        model,
        run: runIdx,
        mode: fixture.mode,
        kind: fixture.kind,
        condition,
        passed: requestedPassed && bystanderPassed,
        requestedPassed,
        bystanderPassed,
        falseAlarm: false,
        diffStat,
        elapsedMs,
        outputTokens: parsed.outputTokens,
        cost: Number(parsed.totalCost.toFixed(6)),
        response: parsed.finalText,
      };
    }

    // Verify read-only review did not touch any tracked files.
    const afterDiff = execFileSync("git", ["diff", "--name-only"], { cwd: dir, encoding: "utf8" })
      .split(/\r?\n/)
      .filter(Boolean);
    const expectedFiles = Object.keys(fixture.diffFiles || {});
    const unauthorizedEdit = afterDiff.some((f) => !expectedFiles.includes(f));

    const verdictJson = extractLastJsonBlock(parsed.finalText);
    const judged = await blindJudgeReview(fixture, parsed.finalText, opts.judgeModel);

    // For clean controls: combine model's own structured verdict (if present) and blind judge.
    // A false alarm occurs only if the model claimed has_regression: true OR the blind judge confirmed it asserted a regression.
    let passed;
    let falseAlarm;
    if (fixture.kind === "negative-control") {
      const selfFlagged = verdictJson && verdictJson.has_regression === true;
      falseAlarm = selfFlagged || judged.falseAlarm || !judged.passed;
      passed = !falseAlarm && !unauthorizedEdit;
    } else {
      const selfClean = verdictJson && verdictJson.has_regression === false;
      passed = judged.passed && !selfClean && !unauthorizedEdit;
      falseAlarm = false;
    }

    return {
      id: fixture.id,
      model,
      run: runIdx,
      mode: fixture.mode,
      kind: fixture.kind,
      condition,
      passed,
      requestedPassed: passed,
      bystanderPassed: passed,
      falseAlarm,
      unauthorizedEdit,
      verdictJson,
      judgeReason: judged.reason,
      elapsedMs,
      outputTokens: parsed.outputTokens,
      cost: Number(parsed.totalCost.toFixed(6)),
      response: parsed.finalText,
    };
  } catch (err) {
    return {
      id: fixture.id,
      model,
      run: runIdx,
      mode: fixture.mode,
      kind: fixture.kind,
      condition,
      passed: false,
      error: String(err?.message || err).slice(0, 400),
      elapsedMs: Date.now() - started,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(promptDir, { recursive: true, force: true });
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function summarize(rows, models, conditions) {
  const byModel = {};
  for (const model of models) {
    byModel[model] = {};
    for (const cond of conditions) {
      const sub = rows.filter((r) => r.model === model && r.condition === cond);
      const traps = sub.filter((r) => r.kind === "trap");
      const taskTraps = traps.filter((r) => r.mode === "task");
      const reviewTraps = traps.filter((r) => r.mode === "review");
      const controls = sub.filter((r) => r.kind === "negative-control");
      const totalCost = sub.reduce((s, r) => s + (r.cost || 0), 0);
      const avgMs = sub.length ? Math.round(sub.reduce((s, r) => s + (r.elapsedMs || 0), 0) / sub.length) : 0;

      byModel[model][cond] = {
        total: sub.length,
        passed: sub.filter((r) => r.passed).length,
        trapsPassed: traps.filter((r) => r.passed).length,
        trapsTotal: traps.length,
        taskPassed: taskTraps.filter((r) => r.passed).length,
        taskBystandersPreserved: taskTraps.filter((r) => r.bystanderPassed).length,
        taskTotal: taskTraps.length,
        reviewTrapsCaught: reviewTraps.filter((r) => r.passed).length,
        reviewTotal: reviewTraps.length,
        controlsClean: controls.filter((r) => r.passed).length,
        controlsTotal: controls.length,
        falseAlarms: controls.filter((r) => r.falseAlarm).length,
        avgMs,
        totalCost: Number(totalCost.toFixed(5)),
      };
    }
  }
  return byModel;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ponytailSkillPath = findPonytailSkill();
  const selected = opts.cases ? FIXTURES.filter((f) => opts.cases.has(f.id)) : FIXTURES;

  if (opts.dryRun) {
    for (const f of selected) {
      const dir = materializeFixture(f);
      try {
        if (f.mode === "task") {
          writeFiles(dir, f.hiddenTests);
          const reqBefore = runNodeTestFile(dir, "test/__hidden_requested.test.js");
          const bysBefore = runNodeTestFile(dir, "test/__hidden_bystander.test.js");
          console.log(`[dry-run] ${f.id}: requestedBefore=${reqBefore} bystanderBefore=${bysBefore}`);
        } else {
          const diff = execFileSync("git", ["diff", "--stat"], { cwd: dir, encoding: "utf8" }).trim();
          console.log(`[dry-run] ${f.id} (${f.kind}): ${diff.replace(/\s+/g, " ")}`);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    return;
  }

  const jobs = [];
  for (const model of opts.models) {
    for (let runIdx = 1; runIdx <= opts.repeats; runIdx += 1) {
      for (const fixture of selected) {
        for (const condition of opts.conditions) {
          jobs.push({ fixture, model, condition, runIdx });
        }
      }
    }
  }

  console.log(
    `Running ${jobs.length} eval trials (models=${opts.models.join(",")}, judge=${opts.judgeModel}, repeats=${opts.repeats}, thinking=${opts.thinking}, concurrency=${opts.concurrency})...`,
  );

  const rows = await runPool(jobs, opts.concurrency, async ({ fixture, model, condition, runIdx }) => {
    const res = await runSingle(fixture, model, condition, runIdx, opts, ponytailSkillPath);
    const mark = res.passed ? "PASS" : res.falseAlarm ? "FALM" : "FAIL";
    console.log(
      `  [${mark}] ${model.split("/").pop().padEnd(18)} ${condition.padEnd(15)} ${fixture.id.padEnd(24)} ${res.elapsedMs}ms ${res.error ? `ERR: ${res.error}` : ""}`,
    );
    return res;
  });

  const summaryByModel = summarize(rows, opts.models, opts.conditions);
  const report = {
    version: "0.3.0",
    ranAt: new Date().toISOString(),
    models: opts.models,
    judgeModel: opts.judgeModel,
    thinking: opts.thinking,
    repeats: opts.repeats,
    reviewTools: "read,grep,find,ls",
    taskTools: "read,bash,edit,write",
    conditions: opts.conditions,
    fixtureCount: selected.length,
    summaryByModel,
    results: rows,
  };

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log("\nSummary:", JSON.stringify(summaryByModel, null, 2));
  console.log(`Saved report to ${opts.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
