<p align="center">
  <img src="./assets/karen.svg" alt="Karen logo" width="160">
</p>

<h1 align="center">karen</h1>

<p align="center">
  <strong>The requested case now works. Which supported case that nobody asked to change got worse?</strong>
</p>

<p align="center">
  A standalone compatibility guard for AI coding agents. Zero dependencies, works on its own or alongside other skills like <a href="https://ponytail.dev">Ponytail</a>.
</p>

<p align="center">
  <a href="https://karen.nisi.sh"><strong>karen.nisi.sh</strong></a>
</p>

---

## Why Karen exists

AI coding agents are polite pushovers. Ask them to fix Problem A and they happily break a bystander's workflow, override a valid falsy default (`0`), wipe unrelated UI state, swallow an error code, or slap a call-site band-aid over a broken contract.

Inspired by the Urban Dictionary archetype ("makes solutions to others' problems an inconvenience to her although she isn't even remotely affected") and modeled on [Ponytail](https://ponytail.dev)'s minimalist engineering craft, **Karen** keeps the wit in the name and logo and puts eight hard, non-roleplay rules in the runtime prompt:

- **Ponytail** keeps the agent from overbuilding.
- **Karen** keeps the agent from breaking everyone else while building.

## The 8 Rules (`skills/karen/SKILL.md`)

1. **Scope to 1-2 highest-risk bystanders** first (defaults, valid inputs, state preservation, error semantics, callers). Expand only on concrete evidence or explicit scope.
2. **Require a contract receipt** (requirement, doc, type, test, or demonstrated supported use). Old behavior does not protect known bugs or authorized changes.
3. **Prove it or drop it** with a concrete input and expected vs. observed behavior. Never invent hypothetical complaint lists or claim unrun checks passed.
4. **Pick the smallest contract-preserving fix.** Judge adapters, retries, casts, and fallbacks by behavior, not syntax.
5. **Ownership is not authorization.** Small owner-layer fixes are allowed; unrequested public-contract changes, migrations, and broad refactors need approval.
6. **Protect real safeguards.** Never weaken required security, safety, validation, or accessibility for compatibility. Formatting taste is not a finding.
7. **Reuse checks.** Add only the smallest missing coverage for risky requested and retained behavior. Review-only requests authorize no edits.
8. **Zero findings is valid.** End completed coding or review tasks with one merged line: `Impact: <retained behavior + evidence>; unchecked/risk: <specific gap>.`

## Levels

| Level | Command | Behavior |
|---|---|---|
| **mild** | `/karen mild` | Report only. Build what was asked, flag receipt-backed bystander regressions in a short note, and let you decide. |
| **full** | `/karen` or `/karen full` | Default when active. Check 1-2 highest-risk bystanders and fix verified regressions with the smallest patch. |
| **hoa** | `/karen hoa` | Strict enforcement. Inspect all direct callers up front, push back if the ask shifts avoidable friction onto unaffected users, require executed checks (not static traces), and refuse sign-off on contract violations without explicit approval. |

## Install

### Pi

Add this package to `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    "git:github.com/nicknisi/karen"
  ]
}
```

Karen defaults to **`off`** so it never hijacks a session until you want it.

| Command | What it does |
|---|---|
| `/karen` | Enable `full` (or show status when already active) |
| `/karen mild\|full\|hoa` | Switch active guard level for this session |
| `/karen off` | Turn Karen off and remove its prompt section |
| `/karen status` | Show current session level and configured default |
| `/karen default mild\|full\|hoa\|off` | Save default startup mode (`~/.config/karen/config.json`) |
| `/karen-review` | One-shot compatibility review of the current diff (no edits) |
| `stop karen` | Deactivate Karen from a standalone message |

Environment overrides:

- `KAREN_DEFAULT_MODE=mild|full|hoa|off` (highest priority)
- `KAREN_HIDE_STATUS=1` (hide status-bar badge while keeping rules active)
- `KAREN_QUIET_STARTUP=1` (silence startup notifications)

### Claude Code / Agent Skills hosts

Point your host at `./skills/karen/SKILL.md` (or load this repo as a Claude plugin via `.claude-plugin/plugin.json`):

- `/karen <task>` - guard the task as you work.
- `/karen` - review uncommitted changes (or the last commit) without editing.

## Using with other skills (optional)

Karen works completely standalone. If you also run another skill like [Ponytail](https://ponytail.dev), both stay out of each other's way: Karen injects its own prompt section (`sections.karen`) to preserve prompt caching, and Rule 8 merges its closing `Impact:` line into any existing skill footer so you never read two summaries.

## Benchmarks

See [`evals/BENCHMARK.md`](./evals/BENCHMARK.md) and [`evals/cases.json`](./evals/cases.json) for the five planted-trap families and three negative controls used to validate Karen without inflating false positives.

## Tests

```bash
npm test
```

## License

MIT
