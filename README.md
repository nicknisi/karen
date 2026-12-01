<p align="center">
  <img src="./assets/karen.svg" alt="Karen logo" width="160">
</p>

<h1 align="center">karen</h1>

<p align="center">
  <strong>Show me the receipt.</strong>
</p>

<p align="center">
  An active completion gate for AI coding agents (Pi, Claude Code, CLI, and GitHub Actions). Refuses to let an agent finish a turn with stale checks, weakened tests, failed-check sign-offs, or undisclosed stubs. Zero runtime dependencies.
</p>

<p align="center">
  <a href="https://karen.nisi.sh"><strong>karen.nisi.sh</strong></a>
</p>

---

## Why Karen exists (and how it differs from Ponytail)

[Ponytail](https://ponytail.dev) makes your agent write **less code**. Karen does not tell your agent how to write code at all; Karen stands at the exit counter when the agent tries to end its turn and **demands the receipt**.

Instead of relying on prompt prose alone, Karen hooks directly into the runtime's completion boundary (`agent_before_settle` in Pi 1.7, `Stop` hook in Claude Code) and runs deterministic checks against the turn's actual edit/check timeline and `git diff`:

1. **`stale-check`:** The agent edited code *after* its last passing test/build/lint command.
2. **`failed-check`:** The last verification command failed, yet the agent's reply claims success or "fixed."
3. **`unverified-claim`:** The agent edited code and claimed tests/checks passed, yet zero verification commands ran.
4. **`weakened-test`:** The diff added `.skip()`, `.todo()`, `xit`, `@pytest.mark.skip`, `t.Skip()`, `#[ignore]`, commented-out assertions, empty test `catch {}`, or deleted assertions without replacement.
5. **`missing-check` (`hoa`):** Code was edited with zero verification commands run at all (docs-only edits are ignored).
6. **`unfinished-stub` (`hoa`):** Newly added `TODO`/`FIXME`/`NotImplemented`/`debugger`/debug logs in source files that were not disclosed in the reply.

When a receipt fails, Karen bounces the agent back into the turn with the exact violation (capped at 1 bounce in `full` and 2 in `hoa`, so it never loops infinitely).

## Levels

| Level | Command | Behavior |
|---|---|---|
| **mild** | `/karen mild` | Warn only (0 bounces). Lets the turn settle, then notifies you with any verified receipt failures. |
| **full** | `/karen` or `/karen full` | Active completion gate (up to 1 bounce). Bounces on `stale-check`, `failed-check`, `unverified-claim`, and `weakened-test`. |
| **hoa** | `/karen hoa` | Maximum scrutiny (up to 2 bounces). Enforces all `full` checks plus `missing-check` and undisclosed `unfinished-stub`. |

## Install

### Pi (1 command)

```bash
pi install git:github.com/nicknisi/karen
```

Karen starts **`off`** by default until you turn it on (or set a default with `/karen default full` / `/karen default hoa`).

| Command | What it does |
|---|---|
| `/karen` | Enable `full` (or show status when already active) |
| `/karen mild\|full\|hoa` | Switch active receipt gate level for this session |
| `/karen off` | Disable the completion gate and clear its prompt section |
| `/karen-check [ref]` | One-shot zero-LLM diff check for weakened tests and stubs |
| `/karen default <mode>` | Save default startup mode atomically in `~/.config/karen/config.json` |
| `stop karen` | Standalone message that turns Karen off without burning a turn |

Environment overrides: `KAREN_DEFAULT_MODE=mild|full|hoa|off`, `KAREN_HIDE_STATUS=1`, `KAREN_QUIET_STARTUP=1`.

### Claude Code (`Stop` hook)

Load this repo as a Claude Code plugin (`.claude-plugin/plugin.json` wires `hooks/hooks.json` -> `hooks/claude-stop.js`). When enabled (`KAREN_DEFAULT_MODE=full` or `hoa`, or via `~/.config/karen/config.json`), the `Stop` hook audits the JSONL transcript from the latest turn and blocks premature completion once (`stop_hook_active` anti-loop guard built in).

### CLI & GitHub Action (zero LLM, zero API keys)

```bash
# Check current diff or PR range for weakened/skipped tests (add --hoa for new TODO/stubs)
node bin/karen-check.js --base origin/main...HEAD --fail-on-issues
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
          hoa: "false"
          fail_on_issues: "true"
```

Zero API keys, works on fork PRs, updates a single PR comment in place via `<!-- karen-receipt-gate -->`, and stays completely silent on clean PRs.

## Benchmarks & Tests

```bash
npm test          # 19 deterministic unit tests (core engine, Pi gate, Claude Stop hook, CLI)
npm run eval:dry  # verify all 6 live bounce fixtures materialize cleanly
npm run eval      # run live `pi -p -e pi-extension/index.js` bounce trials
```

See [`evals/BENCHMARK.md`](./evals/BENCHMARK.md) and [`evals/results/latest.json`](./evals/results/latest.json) for objective live results and full transcripts.

## License

MIT
