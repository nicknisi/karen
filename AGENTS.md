# Karen

This repository is a minimal compatibility-guard skill package for AI coding agents (Pi, Claude Code, Codex, and any Agent Skills host).

## Architecture

- `skills/karen/SKILL.md` is the single source of truth for Karen's runtime rules. Never maintain a second copy of the ruleset elsewhere; `pi-extension/index.js` reads this file directly.
- `pi-extension/` is a zero-dependency Node ESM extension for Pi that toggles Karen on or off per session (default `off`) and exposes `/karen` and `/karen-review`.
- `evals/` defines the benchmark task families and negative controls used to validate that Karen catches real collateral regressions without false-positive nagging or scope expansion.
- `site/` holds the standalone static landing page.

## Verification

Run the unit tests with:

```bash
npm test
```
