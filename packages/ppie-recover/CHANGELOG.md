# Changelog — ppie-recover

## 0.2.0

### Behavior changes (recovery outcomes)

- **Thinking-only length stops get a truthful follow-up.** When the cut-off reply had no visible text, the follow-up now says none of it was kept and asks for one small tool step instead of asking the model to continue from a response it never received.

- **`context_overflow` classification now arms the emergency-prune budget.** Previously
  the classification recorded the overflow but the pruner stayed unarmed, so the next
  outgoing payload was not trimmed and the identical 400 replayed until the retry budget
  died (the compaction dead-end). The arming lives in `classifyAndTrack`, the single gate
  every provider error passes through.
- **The length-stop path honors the fallback compaction budget.** `compactionAuthorized`
  was hardcoded `false`, so a length stop could never trigger fallback compaction; it now
  reads `getFallbackCompactionMaxAttempts()` and consumes the budget per attempt
  (`consumeCompactionAttempt`, `peekCompactionAttempt` replace the recovery-budget peek
  on this path).
- **`classifyContextPressure` substitutes `usage.output` for an undeclared output cap.**
  When a model reports no positive `maxTokens`, the cap is unknown here; the continuation
  must at least be able to repeat what the truncated response produced, so observed output
  stands in for the ceiling. (When a provider such as `ppie-custom-provider` 0.2.0
  registers the context window as `maxTokens`, that positive value is used directly.)
- Dev dependency ranges on `@earendil-works/pi-*` move to `^1.5.2`.
