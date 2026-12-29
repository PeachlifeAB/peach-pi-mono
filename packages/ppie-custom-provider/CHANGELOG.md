# Changelog — ppie-custom-provider

## 0.2.0

### Behavior changes (spend-affecting)

- **The silent 16,384 output cap is gone.** Models discovered from a server that declares
  no `max_tokens` now register their `contextWindow` as `maxTokens`, because pi's model
  schema rejects `0` and fills its default `16384` (which previously overrode the server's
  Max Tokens setting). The server min-clamps the request value to the remaining window, so
  output may fill the context — which can raise spend on servers that declare no ceiling.
  See `README.md` to cap output per model with `modelOverrides.<model>.maxTokens` in
  `models.json`. See ADR-0001 (amended 2026-12-09).
- **Startup discovery failure is logged once per process** (`discovery_failed`) and the
  catalog-fill path emits a one-time registration notice when a discovered model's
  output cap differs from what the server declares.
- Dev dependency ranges on `@earendil-works/pi-*` move to `^1.5.2`.
