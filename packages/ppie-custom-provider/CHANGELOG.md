# Changelog — ppie-custom-provider

## 0.2.0

### Behavior changes (spend-affecting)

- **The silent output cap is gone.** Models discovered from a server that declares no
  `max_tokens` now register with `maxTokens: 0`, which makes pi send no request
  `max_tokens` at all (pi 1.8.0's `if (options?.maxTokens)` guard). Previously the
  extension mirrored pi's own 16384 ceiling onto every such model; because pi merges
  per field with `??`, the request value won over the server's Max Tokens setting and
  silently capped it. The server's own setting now governs — which can raise spend on
  servers that declare no ceiling. See ADR-0001 (amended 2026-12-09).
- **Startup discovery failure is logged once per process** (`discovery_failed`) and the
  catalog-fill path emits a one-time registration notice when a discovered model's
  output cap differs from what the server declares.
- Dev dependency ranges on `@earendil-works/pi-*` move to `^1.5.2`.
