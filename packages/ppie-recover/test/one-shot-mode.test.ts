import assert from "node:assert/strict";
import test from "node:test";
import { AgentSession, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createCompactionCoordinator } from "../src/compaction-coordinator.ts";
import { createLengthStopHandler } from "../src/length-stop.ts";
import { installRetrySessionAdapter } from "../src/pi-agent-session-retry-adapter.ts";
import { createRecoveryBudget } from "../src/recovery-budget.ts";
import retry from "../src/retry.ts";
import { resolveRetryPolicy } from "../src/retry-policy.ts";
import { createStatusController } from "../src/status.ts";
import { asExtensionApi, asExtensionContext, CtxFakeCore, PiFakeCore } from "./fakes/pi-fakes.ts";

const CONTINUE_PROMPT = "Continue exactly from where your previous response stopped. Do not repeat earlier text.";
const THINKING_ONLY_PROMPT =
	"Your last reply reached the output limit while you were still thinking, so none of it was kept. Take one small step with a tool now. Do not write long lists or drafts in your thoughts.";

function makeSession(mode: ExtensionContext["mode"]) {
	const piCore = new PiFakeCore();
	const ctxCore = new CtxFakeCore();
	ctxCore.mode = mode;
	ctxCore.contextWindow = 200_000;
	ctxCore.model = { maxTokens: 4_096, contextWindow: 200_000 };
	const sessionManager = { getBranch: () => [] as unknown[] };
	Object.defineProperty(ctxCore, "sessionManager", { value: sessionManager });
	let settingsReads = 0;
	const agent = {
		state: { messages: [] as unknown[] },
		signal: undefined,
		waitForIdle: async () => {},
	};
	const session = {
		sessionManager,
		agent,
		isIdle: true,
		waitForIdle: async () => {},
		_retryAttempt: 0,
		settingsManager: {
			getRetrySettings: () => {
				settingsReads++;
				return { enabled: false, maxRetries: 0, baseDelayMs: 0 };
			},
		},
	};
	installRetrySessionAdapter();
	// Bind the fake session through the patched subscribe so drivingLock tracks it.
	try {
		AgentSession.prototype.subscribe.call(session as unknown as AgentSession, () => {});
	} catch {
		// Real subscribe expects internal listener fields; rememberSession already ran first.
	}
	const pi = asExtensionApi(piCore);
	const ctx = asExtensionContext(ctxCore);
	const policy = resolveRetryPolicy({ retry: { seconds_before_first_retry: 16 } });
	retry(pi, { policy });
	return {
		piCore,
		ctxCore,
		ctx,
		session,
		agent,
		reads: () => settingsReads,
		prepareRetry: (message: unknown) =>
			(
				AgentSession.prototype as unknown as {
					_prepareRetry: (this: object, m: unknown) => Promise<boolean>;
				}
			)._prepareRetry.call(session, message),
	};
}

for (const mode of ["print", "json"] as const) {
	test(`${mode}: connection drop leaves retry to Pi instead of blocking _prepareRetry`, async () => {
		const env = makeSession(mode);
		const msg = { role: "assistant", stopReason: "error", errorMessage: "terminated" };
		env.agent.state.messages = [msg];
		env.piCore.emit("message_end", { msg }, env.ctx);
		await env.prepareRetry(msg);
		assert.equal(env.reads(), 1, `expected Pi's _prepareRetry to run in ${mode} mode`);
	});

	test(`${mode}: 5xx error leaves retry to Pi instead of blocking _prepareRetry`, async () => {
		const env = makeSession(mode);
		const msg = { role: "assistant", stopReason: "error", errorMessage: "503 Service Unavailable" };
		env.agent.state.messages = [msg];
		env.piCore.emit("message_end", { msg }, env.ctx);
		await env.prepareRetry(msg);
		assert.equal(env.reads(), 1, `expected Pi's _prepareRetry to run for 503 in ${mode} mode`);
	});

	test(`${mode}: explicit max_attempts 0 veto still blocks Pi's _prepareRetry`, async () => {
		const env = makeSession(mode);
		const msg = { role: "assistant", stopReason: "error", errorMessage: "429 rate limit exceeded" };
		env.agent.state.messages = [msg];
		env.piCore.emit("message_end", { msg }, env.ctx);
		assert.equal(await env.prepareRetry(msg), false);
		assert.equal(env.reads(), 0);
	});

	test(`${mode}: context overflow does not schedule a post-settle coordinator wait`, () => {
		const env = makeSession(mode);
		const msg = {
			role: "assistant",
			stopReason: "error",
			errorMessage: "prompt is too long: 213462 tokens > 200000 maximum",
		};
		env.agent.state.messages = [msg];
		env.piCore.emit("message_end", { msg }, env.ctx);
		const notices = env.ctxCore.ui.notifications.map((n) => n.message);
		assert.equal(
			notices.some((m) => m.includes("attempting bounded context recovery")),
			false,
			`unexpected deferred core wait notice in ${mode} mode: ${JSON.stringify(notices)}`,
		);
	});

	test(`${mode}: memory guard does not schedule a dead post-settle compaction wait`, async () => {
		const env = makeSession(mode);
		const msg = {
			role: "assistant",
			stopReason: "error",
			errorMessage: "500 prefill context too large for available memory",
		};
		env.agent.state.messages = [msg];
		env.piCore.emit("message_end", { msg }, env.ctx);
		const notices = env.ctxCore.ui.notifications.map((n) => n.message);
		assert.equal(
			notices.some((m) => m.includes("waiting for compaction")),
			false,
			`unexpected memory guard compaction wait in ${mode} mode: ${JSON.stringify(notices)}`,
		);
		await env.prepareRetry(msg);
		assert.equal(env.reads(), 1, `expected Pi's _prepareRetry to run for 500 memory_guard in ${mode} mode`);
	});

	test(`${mode}: cut-off reply with visible text still queues synchronous follow-up`, () => {
		const env = makeSession(mode);
		const msg = {
			role: "assistant",
			stopReason: "length",
			usage: { input: 100, output: 100 },
			content: [{ type: "text", text: "x".repeat(40) }],
		};
		env.piCore.emit("message_end", { msg }, env.ctx);
		assert.deepEqual(
			env.piCore.sentUserMessages.map((entry) => entry.message),
			[CONTINUE_PROMPT],
		);
	});

	test(`${mode}: thinking-only cut-off reply still queues synchronous follow-up`, () => {
		const env = makeSession(mode);
		const msg = {
			role: "assistant",
			stopReason: "length",
			usage: { input: 100, output: 100 },
			content: [{ type: "thinking", thinking: "x".repeat(120) }],
		};
		env.piCore.emit("message_end", { msg }, env.ctx);
		assert.deepEqual(
			env.piCore.sentUserMessages.map((entry) => entry.message),
			[THINKING_ONLY_PROMPT],
		);
	});

	test(`${mode}: stale output budget does not suppress length-stop follow-up`, () => {
		const env = makeSession(mode);
		env.piCore.emit(
			"before_provider_request",
			{ payload: { max_tokens: 1_000, messages: [{ role: "user", content: "hi" }] } },
			env.ctx,
		);
		const msg = {
			role: "assistant",
			stopReason: "length",
			usage: { input: 10_000, output: 1_000 },
			content: [{ type: "text", text: "x".repeat(40) }],
		};
		env.piCore.emit("message_end", { msg }, env.ctx);
		assert.deepEqual(
			env.piCore.sentUserMessages.map((entry) => entry.message),
			[CONTINUE_PROMPT],
		);
	});

	test(`${mode}: compaction-gated length stop does not schedule a dead post-settle coordinator wait`, () => {
		const core = new CtxFakeCore();
		core.mode = mode;
		core.contextWindow = 127_000;
		core.model = { maxTokens: 4_096 };
		const ctx = asExtensionContext(core);
		let requests = 0;
		const coordinator = createCompactionCoordinator({
			defer: (ms, fn) => {
				requests++;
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
		handler.handle(ctx, {
			role: "assistant",
			stopReason: "length",
			usage: { input: 0, cacheRead: 118_308, cacheWrite: 76, output: 4_563 },
			content: [{ type: "text", text: "x".repeat(40) }],
		});
		coordinator.onAgentSettled();
		assert.equal(coordinator.hasActiveRequest(), false);
		assert.equal(requests, 0);
	});
}

for (const mode of ["tui", "rpc"] as const) {
	test(`${mode}: interactive and RPC sessions still own transient retry and block _prepareRetry`, async () => {
		const env = makeSession(mode);
		const msg = { role: "assistant", stopReason: "error", errorMessage: "terminated" };
		env.agent.state.messages = [msg];
		env.piCore.emit("message_end", { msg }, env.ctx);
		assert.equal(await env.prepareRetry(msg), false);
		assert.equal(env.reads(), 0, `expected ppie-recover to keep ownership in ${mode} mode`);
	});
}
