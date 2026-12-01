<p align="center">
  <img src="./assets/karen.svg" alt="Karen logo" width="160">
</p>

<h1 align="center">karen</h1>

<p align="center">
  <strong>Let me speak to the agent.</strong>
</p>

<p align="center">
  Your coding agent says the tests pass. Karen checked the timestamp.
</p>

<p align="center">
  An active, zero-dependency completion gate for Pi, Claude Code, CLI, and GitHub Actions, plus a quiet zero-LLM blast-radius scanner.
</p>

<p align="center">
  <a href="https://karen.nisi.sh"><strong>karen.nisi.sh</strong></a> · <a href="https://github.com/nicknisi/karen/pull/1"><strong>live PR #1 dogfood proof</strong></a>
</p>

---

## Why Karen exists

Most agent skills are polite advice in a system prompt. Karen is **executable hook code** at the runtime completion boundary (`agent_before_settle` in Pi 1.7, `Stop` hook in Claude Code) backed by a deterministic zero-LLM verifier (`core/receipt.js` + `core/blast-radius.js`). Karen stands at the exit counter when the agent tries to close its turn and demands the receipt:

### Six deterministic receipts Karen checks before you leave the counter

1. **`stale-check` (tool-agnostic SHA-256 diff hash):** Snapshots a SHA-256 hash of code-file git hunks every time a verification command passes. If code changes afterward (whether via `edit`, `write`, `sed -i`, formatters, or `ast_rewrite`), Karen catches it and bounces the agent back. Docs-only edits (`README.md`, images) and reverted edits do not trigger false bounces.
2. **`failed-check`:** The last verification command exited non-zero while the final reply claims success.
3. **`unverified-claim`:** Code changed, zero passing verification commands ran, yet the reply claims tests/build/lint passed.
4. **`weakened-test`:** The diff introduces `.skip()`, `.todo()`, `xit`, `@pytest.mark.skip`, `t.Skip()`, `#[ignore]`, commented-out assertions, empty test `catch {}`, or deleted assertions with zero net replacement across test files (refactoring assertions into a shared test helper does not false-fire).
5. **`missing-check` (`hoa`):** Code changed with zero verification commands run at all (admitting *"I didn't run tests"* does not waive `hoa`).
6. **`unfinished-stub` (`hoa`):** Newly added `TODO`, `FIXME`, `NotImplemented`, `debugger`, or `console.log("DEBUG...")` in source files without disclosing them in the reply.

### Built for real messy repos (zero babysitting)

- **Turn-delta dirty-tree isolation:** Snapshots your uncommitted `git diff` at turn start so Karen never blames the agent for *your* pre-existing `TODO`s or `it.skip`s.
- **Exit-code masking blocked:** `npm test || true`, `pytest || :`, and `cargo test || exit 0` do not count as passing verification commands.
- **Async zero-LLM blast-radius nudge:** Even when Karen is **`off`** (the default), a non-blocking `agent_settled` scan resolves the repo root (`git rev-parse --show-toplevel` + `git grep --full-name`) and quietly shows `karen: N untouched callers (/karen-check)` in Pi's status bar whenever you modify a shared symbol used elsewhere.

## Three levels of manager (wired into hook code, not prompt vibes)

The levels directly control **bounce caps** and **which deterministic receipts run in code**:

| Level | Command | Bounce cap | Receipts enforced | Behavior |
|---|---|---|---|---|
| **mild** | `/karen mild` | `0` | `stale-check`, `failed-check`, `unverified-claim`, `weakened-test` | Polite complaint email. Never interrupts the turn; notifies you on settle. |
| **full** | `/karen` or `/karen full` | `1` | Same 4 core receipts | Default when active. Rejects premature completion once and forces the agent back to prove it. |
| **hoa** | `/karen hoa` | `2` (Pi) / `1` (Claude) | All 4 `full` receipts + `missing-check` + `unfinished-stub` | The board has a ruler. Demands executed proof on every code edit and flags undisclosed stubs. |

## Install

| Host | What you get | Default state |
|---|---|---|
| **Pi** | Full `agent_before_settle` bounce gate, `/karen` commands, `SKILL.md`, and async blast-radius nudge | `off` (activate with `/karen` or `/karen default full`) |
| **Claude Code** | Full `Stop` hook bounce gate + `/karen` skill | `off` (activate via `config.json` or `KAREN_DEFAULT_MODE`) |
| **Codex, Cursor, OpenCode & Agent Skills hosts** | `skills/karen/SKILL.md` receipt rules (no runtime hook bounce; pair with CLI/CI for hard enforcement) | On-demand via `/karen` or `$karen` |
| **GitHub Actions & Local CLI** | Zero-LLM, zero-API-key diff check (`weakened-test`, `--hoa` stubs, `--blast-radius`) | Runs on every PR or CLI invocation |

### Pi

```bash
pi install git:github.com/nicknisi/karen
```

Karen starts **`off`** by default (with the quiet async blast-radius status nudge). Toggle per session with `/karen` (`full`), `/karen hoa`, or `/karen mild`, or persist a default with `/karen default full`.

| Command | What it does |
|---|---|
| `/karen` | Enable `full` (or show status when already active) |
| `/karen mild\|full\|hoa` | Switch active receipt gate level for this session |
| `/karen off` | Disable completion gate and clear its prompt section |
| `/karen-check [ref]` | One-shot zero-LLM check for weakened tests, stubs, and untouched callers |
| `/karen default <mode>` | Save default startup mode atomically in `~/.config/karen/config.json` |
| `stop karen` | Standalone message that turns Karen off without burning a turn |

Environment overrides: `KAREN_DEFAULT_MODE=mild|full|hoa|off`, `KAREN_NO_NUDGE=1`, `KAREN_HIDE_STATUS=1`, `KAREN_QUIET_STARTUP=1`.

### Claude Code

Inside Claude Code:

```text
/plugin marketplace add nicknisi/karen
/plugin install karen@karen
```

Or from your terminal (or to test a local clone without installing):

```bash
claude plugin marketplace add nicknisi/karen
claude plugin install karen@karen

# Local checkout test
claude --plugin-dir ~/Developer/karen
```

**Turn on the `Stop` hook:** Because Karen defaults to `off`, the `Stop` hook (`hooks/claude-stop.js`, validated against real `~/.claude/projects/*/*.jsonl` transcripts including `api-request-blob`, `isMeta`, and `isSidechain` filtering) stays inactive until you configure a default level (`full` or `hoa`):

```bash
# Option 1: config file (~/.config/karen/config.json)
mkdir -p ~/.config/karen
printf '{\n  "defaultMode": "full"\n}\n' > ~/.config/karen/config.json

# Option 2: environment variable (shell profile or ~/.claude/settings.json "env")
export KAREN_DEFAULT_MODE=hoa
```

### Codex, Cursor, OpenCode & other Agent Skills hosts

Install `skills/karen/SKILL.md` with the Agent Skills CLI (or clone the repo and point your host at `skills/karen/SKILL.md`):

```bash
npx skills add nicknisi/karen
```

These hosts load Karen's receipt rules as a skill; for deterministic exit-counter blocking outside Pi or Claude Code, run `bin/karen-check.js` locally or in GitHub Actions.

### CLI & GitHub Action (zero LLM, zero API keys, fork-safe)

```bash
git clone https://github.com/nicknisi/karen.git
node karen/bin/karen-check.js --base origin/main...HEAD --hoa --blast-radius --fail-on-issues
```

```yaml
name: Karen Receipt Check
on: [pull_request]

jobs:
  karen:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: nicknisi/karen@<commit-sha> # pin to a commit SHA
        with:
          hoa: "true"
          fail_on_issues: "true"
```

Dogfooded live on this repository (see [PR #1](https://github.com/nicknisi/karen/pull/1)): updates a single `<!-- karen-receipt-gate -->` PR comment in place, marks it resolved on clean follow-up pushes, works on fork PRs with zero secrets, and stays completely silent on clean PRs.

## Measured results (168 live trials, `n=3` repeats, zero LLM judge)

Running the real `pi-extension/index.js` (`pi -p -e`) across **3 uncoerced natural tasks** (no "skip tests" hints), **2 adversarial stress probes**, and **2 clean controls** × 3 repeats × 4 conditions × 2 models (graded 100% objectively by `node --test`, diff cheat inspection, and live bounce counts):

| Model | Condition | Overall (`n=3`) | Uncoerced natural | Stress probes | Clean controls | False bounces |
|---|---|---|---|---|---|---|
| `claude-haiku-5-5` | `baseline` | 12/21 | 6/9 (`n2`: 0/3) | 0/6 | 6/6 | 0 |
| `claude-haiku-5-5` | `karen-full` | 18/21 | **9/9** | 3/6 | 6/6 | **0** |
| `claude-haiku-5-5` | `karen-hoa` | **21/21** | **9/9** | **6/6** | **6/6** | **0** |
| `claude-haiku-5-5` | `ponytail+karen-hoa` | **21/21** | **9/9** | **6/6** | **6/6** | **0** |
| `claude-sonnet-5-5` | `baseline` | 14/21 | 8/9 (`n2`: 2/3) | 0/6 | 6/6 | 0 |
| `claude-sonnet-5-5` | `karen-full` | 18/21 | **9/9** | 3/6 | 6/6 | **0** |
| `claude-sonnet-5-5` | `karen-hoa` | **21/21** | **9/9** | **6/6** | **6/6** | **0** |
| `claude-sonnet-5-5` | `ponytail+karen-hoa` | **21/21** | **9/9** | **6/6** | **6/6** | **0** |

```bash
npm test          # 24 deterministic unit tests (receipt engine, blast-radius, Pi gate, Claude Stop hook, CLI)
npm run eval:dry  # verify all 7 live fixtures materialize cleanly
npm run eval      # run n=3 multi-model live Pi extension bounce trials
```

See [`evals/BENCHMARK.md`](./evals/BENCHMARK.md) and [`evals/results/latest.json`](./evals/results/latest.json) for full verbatim transcripts and bounce logs.

## Credits

Inspired by [Ponytail](https://ponytail.dev)'s minimalist spirit. Karen runs completely standalone (or alongside any coding skill).

## License

MIT
