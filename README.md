<p align="center">
  <img src="./assets/karen.svg" alt="Karen logo" width="160">
</p>

<h1 align="center">karen</h1>

<p align="center">
  <strong>The requested case now works. Which supported case that nobody asked to change got worse?</strong>
</p>

<p align="center">
  A tight compatibility guard for AI coding agents. Companion to <a href="https://ponytail.dev">Ponytail</a>.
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

## Install

### Pi

Add this package to `~/.pi/agent/settings.json` (or install from git once published):

```json
{
  "packages": [
    "../../Developer/karen"
  ]
}
```

Karen defaults to **`off`** so it never hijacks a session until you want it.

| Command | What it does |
|---|---|
| `/karen` | Toggle on (or show status when already on) |
| `/karen on` / `/karen off` | Turn Karen on or off for this session |
| `/karen status` | Show current session mode and configured default |
| `/karen default on\|off` | Save default startup mode (`~/.config/karen/config.json`) |
| `/karen-review` | One-shot compatibility review of the current diff (no edits) |
| `stop karen` | Deactivate Karen from a standalone message |

Environment overrides:

- `KAREN_DEFAULT_MODE=on|off` (highest priority)
- `KAREN_HIDE_STATUS=1` (hide status-bar badge while keeping rules active)
- `KAREN_QUIET_STARTUP=1` (silence startup notifications)

### Claude Code / Agent Skills hosts

Point your host at `./skills/karen/SKILL.md` (or load this repo as a Claude plugin via `.claude-plugin/plugin.json`):

- `/karen <task>` - guard the task as you work.
- `/karen` - review uncommitted changes (or the last commit) without editing.

## Pairing with Ponytail

Run Ponytail to write the smallest diff, and toggle `/karen on` (or run `/karen-review` before committing) to verify that the minimal diff did not quietly break an unaffected caller or contract. Both extensions inject separate prompt sections (`sections.ponytail` and `sections.karen`) so prompt caching stays intact, and Rule 8 merges Karen's closing `Impact:` line into Ponytail's footer.

## Benchmarks

See [`evals/BENCHMARK.md`](./evals/BENCHMARK.md) and [`evals/cases.json`](./evals/cases.json) for the five planted-trap families and three negative controls used to validate Karen without inflating false positives.

## Tests

```bash
npm test
```

## License

MIT
