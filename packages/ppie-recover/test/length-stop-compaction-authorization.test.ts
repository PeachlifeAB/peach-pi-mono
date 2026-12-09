import assert from "node:assert/strict";
import test from "node:test";
import { createCompactionCoordinator } from "../src/compaction-coordinator.ts";
import { createLengthStopHandler } from "../src/length-stop.ts";
import { createRecoveryBudget } from "../src/recovery-budget.ts";
import { createStatusController } from "../src/status.ts";
import { asExtensionContext, CtxFakeCore } from "./fakes/pi-fakes.ts";

// 2026-11-18 incident: context sat ~93% of the window (below the core
// compaction threshold), the output budget was exhausted mid-thinking, and
// the core never compacted. The context-overflow path gates its fallback
// compaction on memory_overflow_protection.compaction.forced (budget > 0);
// the length-stop path must honor the same authority instead of hardcoding
// compactionAuthorized=false and stopping the session.

function authorizationHarness(fallbackCompactionMaxAttempts: number) {
	const core = new CtxFakeCore();
	core.contextWindow = 127_000;
	core.model = { maxTokens: 4096 };
	const ctx = asExtensionContext(core);
	const terminals: Array<{ message: string; cause?: string }> = [];
	let compactCalls = 0;
	const coordinator = createCompactionCoordinator({
		defer: (ms, fn) => {
			const timer = setTimeout(fn, ms);
			return () => clearTimeout(timer);
		},
	});
	const { setStatus, clearStatus } = createStatusController();
	const budget = createRecoveryBudget(() => 5);
	const handler = createLengthStopHandler({
		pi: { sendUserMessage: () => {} },
		setStatus,
		clearStatus,
		showRetryStatus: () => {},
		notify: () => {},
		terminal: (_ctx, message, cause) => terminals.push({ message, cause }),
		compact: async () => {
			compactCalls++;
			return { kind: "completed" };
		},
		consumeCompactionAttempt: () => budget.consume(),
		consumeRecoveryAttempt: () => ({ allowed: true, attempt: 1, limit: 5 }),
		peekCompactionAttempt: () => budget.peek(),
		coordinator,
		getOverflowRetryDelayMs: () => 90_000,
		getCompactionWarningMs: () => undefined,
		getCompactionStallCheckMs: () => 180_000,
		getCompactionStallRetryMs: () => 480_000,
		getFallbackCompactionMaxAttempts: () => fallbackCompactionMaxAttempts,
		isCurrent: () => true,
		regenerateLengthOverflow: () => {},
		armOutputHeadroomRestore: () => {},
		pendingMessagesGate: {
			runWhenClear: (_ctx, _label, action) => action(),
			hasPending: () => false,
			cancel: () => {},
		},
	});
	// Substantial progress (16k thinking chars) plus needs-compaction pressure
	// (122,947 of 127,000 tokens used; 4,053 remaining <= 4,096 maxTokens)
	// -> plan "compact-then-follow-up".
	const stop = () =>
		handler.handle(ctx, {
			role: "assistant",
			stopReason: "error",
			rawStopReason: "incomplete.max_tokens",
			usage: { input: 0, cacheRead: 118_308, cacheWrite: 76, output: 4563 },
			content: [{ type: "thinking", thinking: "x".repeat(16_000) }],
		});
	return { coordinator, terminals, stop, compactCalls: () => compactCalls };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

test("length-stop self-compacts when forced compaction is authorized and the core does not compact", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { coordinator, terminals, stop, compactCalls } = authorizationHarness(2);

	stop();
	assert.equal(terminals.length, 0, "no terminal while the defer window is pending");
	coordinator.onAgentSettled();
	t.mock.timers.tick(90_000);
	await flushMicrotasks();

	assert.equal(compactCalls(), 1, "the authorized fallback compacted on its own");
	assert.equal(coordinator.phase(), "awaiting-lifecycle");
	assert.equal(terminals.length, 0, "no terminal stop: the follow-up waits for lifecycle completion");
});

test("length-stop yields not-authorized when forced compaction is disabled and the core does not compact", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { coordinator, terminals, stop, compactCalls } = authorizationHarness(0);

	stop();
	coordinator.onAgentSettled();
	t.mock.timers.tick(90_000);
	await flushMicrotasks();

	assert.equal(compactCalls(), 0, "no compaction was authorized");
	assert.equal(terminals.length, 1);
	assert.match(terminals[0].message, /Output-limit recovery stopped: compaction could not help/);
	assert.match(terminals[0].message, /no compaction was observed/);
	assert.equal(terminals[0].cause, "compaction-not-authorized");
	assert.equal(coordinator.phase(), "idle");
});
