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
  When a model reports no positive `maxTokens` (or one at least as large as the context
  window), the continuation must at least be able to repeat what the truncated response
  produced, so observed output stands in for the ceiling instead of forcing compaction on
  a nearly empty context.
- **One-shot modes (`-p`, text or JSON) leave retries and post-settle compaction to Pi.**
  Previously `ppie-recover` acquired its driving lock and blocked Pi's `_prepareRetry`
  while scheduling timers that could never fire before `runPrintMode` exited, ending
  recoverable connection drops and 5xx errors immediately. In `print` and `json` modes,
  `ppie-recover` no longer starts detached retries, post-settle compaction waits,
  stale-cap repairs, or model fallbacks; Pi handles retries and context-overflow
  compaction while `max_attempts: 0` vetoes, emergency pruning, and synchronous
  cut-off-reply follow-ups remain active. Interactive and RPC sessions are unchanged.
- Dev dependency ranges on `@earendil-works/pi-*` move to `^1.12.0`.
