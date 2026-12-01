<p align="center">
  <img src="./assets/karen.svg" alt="Karen logo" width="160">
</p>

<h1 align="center">karen</h1>

<p align="center">
  <strong>Let me speak to the diff.</strong>
</p>

<p align="center">
  A standalone compatibility guard for AI coding agents. Hunt like a Karen; report like a senior engineer. Zero runtime dependencies.
</p>

<p align="center">
  <a href="https://karen.nisi.sh"><strong>karen.nisi.sh</strong></a>
</p>

---

## Why Karen exists

AI coding agents routinely make the requested case pass while quietly breaking an adjacent supported behavior: clobbering `0` with `||`, fixing a UI crash by wiping an unrelated draft, patching one caller while leaving a broken shared helper for untouched callers, or dropping a CLI exit code.

Karen pairs an active **5-point Bystander Hunt** with a strict **receipt-or-drop-it exit filter** so the agent checks untouched callers and contracts, then stays quiet when nothing actually broke.

## The 5-Point Bystander Hunt (`skills/karen/SKILL.md`)

1. **Untouched callers and shared owners:** grep callers of every modified export, function, option, route, flag, or schema outside the diff. Before patching around a broken shared helper locally, check its other callers and docs; restoring a documented contract in the owner is a task-bounded fix, not an API redesign.
2. **Falsy and boundary values:** check new defaults, fallbacks (`||`), and guards against `0`, `""`, `false`, `[]`, `{}`, `null`, `undefined`, negatives, and valid strings with spaces or unicode.
3. **Collateral state and focus:** trace unrelated user state (drafts, focus, scroll, sessions, caches) sharing scope with any reset or cleanup.
4. **Error, exit, and output contracts:** check whether `err.code`, HTTP status, CLI exit codes, or stdout/JSON shape shifted downstream.
5. **Documented promises:** check adjacent JSDoc, types, README claims, CLI help, and existing tests against the diff.

**Exit filter:** every finding requires an affected caller, material impact, a contract receipt, and concrete input vs. expected/observed behavior. No checklist dumps, no receipt-less "worth considering" notes, never weaken required security/safety/accessibility, and clean diffs open with `No compatibility regressions found.`

## Levels

| Level | Command | Behavior |
|---|---|---|
| **mild** | `/karen mild` | Report only. Build what was asked, hunt 1-2 highest-risk bystanders, list verified regressions in a note, and let you decide. |
| **full** | `/karen` or `/karen full` | Default when active. Check 1-2 highest-risk bystanders per surface, expand on evidence, and apply the smallest contract-preserving fix. |
| **hoa** | `/karen hoa` | Strict enforcement. Inspect all direct callers up front, push back on avoidable user friction, require executed checks when shell tools exist (or direct caller traces in read-only reviews), and refuse sign-off on contract breaks without approval. |

## Install

### Pi (1 command)

```bash
pi install git:github.com/nicknisi/karen
```

Karen starts **`off`** by default. When Pi settles after an agent run (`agent_settled`), a non-blocking async git blast-radius scanner checks for untouched callers (across the full repo root, even from subfolders) and diff heuristics (`||` fallbacks, band-aid `err.message` checks, `storage.clear()`, dropped error codes), lighting up a quiet status-bar nudge only when a real risk signal fires.

| Command | What it does |
|---|---|
| `/karen` | Enable `full` (or show status when already active) |
| `/karen mild\|full\|hoa` | Switch active guard level for this session |
| `/karen off` | Turn Karen off and remove its prompt section |
| `/karen-review` | One-shot read-only compatibility review of the current diff |
| `/karen scan [ref]` | Run the zero-LLM blast-radius scan immediately |
| `/karen default <mode>` | Save default startup mode (`~/.config/karen/config.json`) |
| `stop karen` | Standalone message that turns Karen off (consumed without burning a turn) |

Environment overrides: `KAREN_DEFAULT_MODE`, `KAREN_NO_NUDGE=1`, `KAREN_HIDE_STATUS=1`, `KAREN_QUIET_STARTUP=1`.

### CLI (`bin/karen-review.js`)

```bash
# Zero-LLM blast-radius scan (default: flags symbols with >=2 untouched callers)
node bin/karen-review.js --scan --base origin/main...HEAD

# Silent-when-clean LLM review (direct API or sandboxed read-only `pi` without bash/secrets/context files)
node bin/karen-review.js --base origin/main...HEAD --quiet-if-clean
```

### GitHub Action (update-in-place, silent on clean PRs)

```yaml
name: Karen Compatibility Check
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
      - uses: nicknisi/karen@<commit-sha> # pin to a specific commit SHA
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          # Or set scan_only: "true" for zero-LLM untouched-caller alerts
```

Security and ergonomics:
- Uses a hidden HTML marker (`<!-- karen-compat-review -->`) to update a single PR comment in place (and marks it resolved when a later push fixes the issue). Clean PRs get zero comments.
- Untrusted PR diffs are nonce-delimited; PR comment output neutralizes `@mentions`, markdown images, and unsafe HTML tags; fork PRs without API secrets skip cleanly instead of failing CI.

### Claude Code / Codex / Agent Skills

Point your host at `skills/karen/SKILL.md` or `.claude-plugin/plugin.json`:

- `/karen <task>` - guard changes as you work.
- `/karen` - review uncommitted changes (or last commit) without editing.

## Benchmarks & Tests

```bash
npm test                                    # unit tests (extension, blast-radius, CLI)
npm run eval:dry                            # verify all 12 un-spoilered fixtures materialize cleanly
npm run eval                                # run matched multi-model evals with blind grading
```

See [`evals/BENCHMARK.md`](./evals/BENCHMARK.md) and [`evals/results/latest.json`](./evals/results/latest.json) for full verbatim transcripts and measured results across Haiku 5.5 and Sonnet 5.5.

## License

MIT
