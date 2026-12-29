import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createCompactionCoordinator } from "../src/compaction-coordinator.ts";
import { createLengthStopHandler } from "../src/length-stop.ts";
import { createRecoveryBudget } from "../src/recovery-budget.ts";
import { createStatusController } from "../src/status.ts";
import { asExtensionContext, CtxFakeCore } from "./fakes/pi-fakes.ts";

const CONTINUE_PROMPT = "Continue exactly from where your previous response stopped. Do not repeat earlier text.";
const THINKING_ONLY_PROMPT =
	"Your last reply reached the output limit while you were still thinking, so none of it was kept. Take one small step with a tool now. Do not write long lists or drafts in your thoughts.";

function buildHandler(sent: string[], options: { contextWindow: number; maxTokens: number }) {
	const core = new CtxFakeCore();
	core.contextWindow = options.contextWindow;
	core.model = { maxTokens: options.maxTokens };
	const ctx = asExtensionContext(core);
	const coordinator = createCompactionCoordinator({
		defer: (ms, fn) => {
			const timer = setTimeout(fn, ms);
			return () => clearTimeout(timer);
		},
	});
	const { setStatus, clearStatus } = createStatusController();
	const budget = createRecoveryBudget(() => 5);
	const handler = createLengthStopHandler({
		pi: { sendUserMessage: (message: string) => sent.push(message) },
		setStatus,
		clearStatus,
		showRetryStatus: () => {},
		notify: () => {},
		terminal: () => {},
		compact: async () => ({ kind: "completed" }),
		consumeCompactionAttempt: () => budget.consume(),
		consumeRecoveryAttempt: () => ({ allowed: true, attempt: 1, limit: 5 }),
		peekCompactionAttempt: () => budget.peek(),
		coordinator,
		getOverflowRetryDelayMs: () => 90_000,
		getCompactionWarningMs: () => undefined,
		getCompactionStallCheckMs: () => 180_000,
		getCompactionStallRetryMs: () => 480_000,
		getFallbackCompactionMaxAttempts: () => 2,
		isCurrent: () => true,
		regenerateLengthOverflow: () => {},
		armOutputHeadroomRestore: () => {},
		pendingMessagesGate: {
			runWhenClear: (_ctx, _label, action) => action(),
			hasPending: () => false,
			cancel: () => {},
		},
	});
	return { handler, coordinator, ctx };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

test("follow-up-now: thinking-only length stop gets the nothing-was-kept message", () => {
	const sent: string[] = [];
	const { handler, ctx } = buildHandler(sent, { contextWindow: 1_000, maxTokens: 128 });
	// Substantial progress via usage/thinking, no visible text; low usage leaves
	// headroom, so the plan is follow-up-now.
	handler.handle(ctx, {
		role: "assistant",
		stopReason: "length",
		usage: { input: 100, output: 100 },
		content: [{ type: "thinking", thinking: "x".repeat(100) }],
	});
	assert.deepEqual(sent, [THINKING_ONLY_PROMPT]);
});

test("follow-up-now: cut-off with visible text keeps the continue message", () => {
	const sent: string[] = [];
	const { handler, ctx } = buildHandler(sent, { contextWindow: 1_000, maxTokens: 128 });
	handler.handle(ctx, {
		role: "assistant",
		stopReason: "length",
		usage: { input: 100, output: 100 },
		content: [{ type: "text", text: "x".repeat(30) }],
	});
	assert.deepEqual(sent, [CONTINUE_PROMPT]);
});

async function driveCompactThenFollowUp(t: TestContext, content: unknown, usage: object) {
	const sent: string[] = [];
	const { handler, coordinator, ctx } = buildHandler(sent, { contextWindow: 127_000, maxTokens: 4096 });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	// Substantial progress with needs-compaction pressure (122,947 of 127,000
	// tokens used; 4,053 remaining <= 4,096 maxTokens) -> compact-then-follow-up.
	handler.handle(ctx, {
		role: "assistant",
		stopReason: "error",
		rawStopReason: "incomplete.max_tokens",
		usage,
		content,
	});
	coordinator.onAgentSettled();
	t.mock.timers.tick(90_000);
	await flushMicrotasks();
	assert.equal(coordinator.phase(), "awaiting-lifecycle");
	coordinator.onSessionBeforeCompact();
	coordinator.onSessionCompact({ willRetry: false });
	return sent;
}

test("compact-then-follow-up: thinking-only length stop gets the nothing-was-kept message", async (t) => {
	const sent = await driveCompactThenFollowUp(t, [{ type: "thinking", thinking: "x".repeat(16_000) }], {
		input: 0,
		cacheRead: 118_308,
		cacheWrite: 76,
		output: 4563,
	});
	assert.deepEqual(sent, [THINKING_ONLY_PROMPT]);
});

test("compact-then-follow-up: cut-off with visible text keeps the continue message", async (t) => {
	const sent = await driveCompactThenFollowUp(t, [{ type: "text", text: "x".repeat(30) }], {
		input: 0,
		cacheRead: 118_308,
		cacheWrite: 76,
		output: 4563,
	});
	assert.deepEqual(sent, [CONTINUE_PROMPT]);
});
