# peach-pi-mono — CODING_STANDARDS

Repo-local standards for this monorepo. Full design thresholds (deep modules,
aggregates, judgment calibration) defer to the shipped `software-design-principles`
baseline; this file owns repo-specific rules only.

## Subagent & Model Selection

- Subagent model: read PI_MODEL, the env var naming the currently set model, and
  use it for background subagents: "When running a subagent task in background
  ONLY use <PI_MODEL>". If PI_MODEL is not set then ask the user what subagent to
  run. This is extremely important since cloud models can cost a lot of money so
  never guess.