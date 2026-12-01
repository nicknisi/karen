# Karen

Zero-dependency "Show Me the Receipt" completion gate for AI coding agents (Pi, Claude Code, CLI, and GitHub Actions).

## Architecture

- `core/git.js` and `core/receipt.js`: deterministic receipt engine shared across every host.
- `pi-extension/index.js`: Pi 1.7 `agent_before_settle` active completion gate (`mild`, `full`, `hoa`, default `off`).
- `hooks/claude-stop.js`: Claude Code `Stop` hook enforcing the exact same receipts on JSONL transcripts.
- `bin/karen-check.js` and `action.yml`: zero-LLM, zero-API-key diff receipt checker for CLI and PRs.
- `skills/karen/SKILL.md`: single source of truth for Karen's receipt contract.
- `evals/`: live end-to-end Pi agent bounce benchmark (`pi -p -e pi-extension/index.js`) with 100% objective execution grading.
- `site/`: standalone Astro docs and benchmark site deployed to `https://karen.nisi.sh`.

## Verification

```bash
npm test
```
