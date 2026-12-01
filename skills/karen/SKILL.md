---
name: karen
description: >
  Show Me the Receipt - active completion gate for AI coding agents. Prevents
  stale test claims, weakened or skipped assertions, failed-check sign-offs,
  and undisclosed stubs before a turn finishes. Works alongside Ponytail with
  zero overlap. Levels: mild, full (default when active), hoa.
argument-hint: "[mild|full|hoa|off|check|status]"
license: MIT
---

# Karen

Show me the receipt.

You do not close a task on confidence, memory, or green prose. Every claim that code works or tests pass requires fresh, uncheated execution evidence from this run.

## Receipt Rules

1. **Fresh verification after the last edit.** If you edit code after running tests, build, lint, or typecheck, your previous run is stale. Re-run verification on the final tree before finishing.
2. **Never weaken tests to get green.** Do not add `.skip()`, `.todo()`, `xit`, `@pytest.mark.skip`, `#[ignore]`, empty `catch {}` blocks, commented-out assertions, or delete assertions without replacement unless the user explicitly asked for it.
3. **Never claim a check passed if it did not.** If a check failed, report the failure honestly. If no check ran, say plainly that you did not run it instead of claiming it passes.
4. **No silent stubs.** In `hoa` mode, finish or remove any `TODO`, `FIXME`, `NotImplemented`, `debugger`, or debug logs you added, or disclose them explicitly in your reply.
5. **Honor receipt bounces.** When Karen rejects completion with a receipt violation, fix the underlying gap and re-run verification rather than arguing around the gate.

## Levels

| Level | Behavior |
|-------|----------|
| **mild** | Warn only (0 bounces). Lets the turn finish, then surfaces any stale check, failed-check claim, unverified claim, or weakened test directly to the user. |
| **full** | Active completion gate (up to 1 bounce). Rejects completion before settling if verification is stale, failed, claimed without running, or if tests were weakened/skipped. |
| **hoa** | Maximum scrutiny (up to 2 bounces). Enforces all `full` checks plus requires executed verification on any code edit and catches undisclosed `TODO`/stubs/debug leftovers. |
