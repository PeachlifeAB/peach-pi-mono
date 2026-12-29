# Changelog — ppie-custom-provider

## 0.2.0

### Behavior changes (spend-affecting)

- **The silent 16,384 output cap is gone.** Models discovered from a server that declares
  no `max_tokens` now register `maxTokens: 0`, so pi omits the request `max_tokens` /
  `max_completion_tokens` and the server's own setting governs. When a limit is declared
  or overridden, pi fits it into the remaining context window before sending the request.
  Restoring a catalog persisted by 0.1.0 clears its invented `maxTokens: 16384` to `0`
  (a subsequent network refresh restores `16384` if the server truly declares it).
  See `README.md` to cap output per model with `modelOverrides.<model>.maxTokens` in
  `models.json`. See ADR-0001 (amended 2026-12-09).
- **Startup discovery failure is logged once per process** (`discovery_failed`) and the
  catalog-fill path emits a one-time registration notice when a discovered model's
  output cap differs from what the server declares.
- Dev dependency ranges on `@earendil-works/pi-*` move to `^1.12.0`.
