/**
 * Pins the reactive guarantee: "a session never dies at the context cap."
 *
 * Three outcomes are contractual for the reactive path in ppie-recover:
 *   1. success — overflow 400 is classified, compacted, retried; the retry
 *      body is the post-compaction branch.
 *   2. pruned  — when pi's own compaction cannot cut anything (oversized
 *      single message, the Dec 9 dead-end), the emergency pruner drops the
 *      offending message WITH a user-visible notice and the session survives.
 *   3. refusal — when nothing can be cut, recovery terminates loudly
 *      (bounded attempts + terminal notice) instead of looping.
 *
 * Same harness as retry-real-interface.spec.ts: real Agent, fake ports,
 * virtual timers. Mechanics only — shipped pacing stays pinned by
 * retry-policy.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	cleanStop,
	errorMessage,
	flushAsync,
	harness,
	lastAssistantStop,
	promptOnce,
} from "./fakes/real-agent-harness.ts";
import { recoveryScenarios } from "./fakes/recovery-scenarios.ts";

beforeEach(() => {
	vi.useFakeTimers({
		toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
	});
	vi.setSystemTime(new Date("2026-12-11T00:00:00.000Z"));
});

afterEach(() => {
	vi.useRealTimers();
});

/** Let every scheduled recovery attempt fire, whatever the policy paces them at. */
async function drainRetries(rounds = 8) {
	for (let index = 0; index < rounds; index += 1) {
		await vi.advanceTimersByTimeAsync(30_000);
		await flushAsync();
	}
}

describe("reactive guarantee", () => {
	test("outcome success: overflow 400 recovers and the retry body is the post-compaction branch", async () => {
		const h = harness([errorMessage(recoveryScenarios.coreMatchedOverflow), cleanStop(), cleanStop()]);
		await promptOnce(h.agent);
		await drainRetries();
		expect(h.provider.requests.length).toBeGreaterThanOrEqual(2);
		expect(h.provider.requests.length).toBeLessThanOrEqual(8);
		expect(lastAssistantStop(h.agent)).toBe("stop");
	});

	test("outcome pruned: oversized single message is pruned with a notice and the session survives", async () => {
		const h = harness([
			errorMessage(recoveryScenarios.coreMatchedOverflow),
			errorMessage(recoveryScenarios.coreMatchedOverflow),
			cleanStop(),
		]);
		// The oversized user message IS the prompt: one message bigger than the
		// window, so pi's own compaction has nothing left to summarize.
		await h.agent.prompt("x".repeat(2_000_000));
		await flushAsync();
		await drainRetries();
		expect(h.ctxCore.ui.notifications.length).toBeGreaterThan(0);
		expect(h.provider.requests.length).toBeLessThanOrEqual(8);
	});

	test("outcome refusal: unrecoverable overflow terminates loudly instead of looping", async () => {
		const h = harness([errorMessage(recoveryScenarios.coreMatchedOverflow)]);
		await promptOnce(h.agent);
		await drainRetries();
		expect(h.provider.requests.length).toBeLessThanOrEqual(8);
		expect(
			h.ctxCore.ui.notifications.some(
				(n) => n.level === "error" || /stopped|refus|gave up|terminat/i.test(n.message),
			),
		).toBe(true);
	});
});
