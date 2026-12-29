import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LIVE_FAILURE_AFTER_MS, loadSessionHistory, startLiveCodexSession } from "./fakes/codex-live-session.ts";

const PI_RETRY_BASE_DELAY_MS = 3_000;
const RECOVER_RETRY_WAIT_SECONDS = 16;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

for (const mode of ["print", "json"] as const) {
	test(`one-shot ${mode}: Pi completes its own retry inside session.prompt() when the connection drops`, async () => {
		const live = await startLiveCodexSession({
			history: loadSessionHistory(),
			sockets: ["stream-then-fail-after-live-delay", "complete"],
			retryWaitSeconds: RECOVER_RETRY_WAIT_SECONDS,
			mode,
			piSettings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: PI_RETRY_BASE_DELAY_MS } },
		});
		const events: Array<{ type: string; willRetry?: boolean; success?: boolean }> = [];
		live.session.subscribe((event) => {
			if (event.type === "agent_end") events.push({ type: event.type, willRetry: event.willRetry });
			if (event.type === "auto_retry_start") events.push({ type: event.type });
			if (event.type === "auto_retry_end") events.push({ type: event.type, success: event.success });
		});
		try {
			const turn = live.session.prompt("continue");
			await vi.advanceTimersByTimeAsync(LIVE_FAILURE_AFTER_MS);
			await vi.advanceTimersByTimeAsync(PI_RETRY_BASE_DELAY_MS + 1_000);
			await turn;

			const lastMessage = live.session.agent.state.messages.at(-1) as { stopReason?: string };
			expect(lastMessage.stopReason).toBe("stop");
			expect(live.socketUrls).toHaveLength(2);
			expect(events).toContainEqual({ type: "auto_retry_start" });
			expect(events).toContainEqual({ type: "auto_retry_end", success: true });
		} finally {
			live.dispose();
		}
	}, 30_000);
}
