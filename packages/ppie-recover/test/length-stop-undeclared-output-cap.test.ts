import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	classifyContextPressure,
	classifyGeneratedProgress,
	planLengthRecovery,
} from "../src/length-stop-classification.ts";

// A provider that registers a model with no declared output ceiling sends no
// request cap (ppie-custom-provider registers maxTokens 0 when the listing
// declares none), so the server's own Max Tokens setting governs. A truncation
// then arrives with no client-side ceiling to compare against; the plan must not
// collapse to "unknown" (a conservative stop) when the context plainly has room.

const MIN_TRUNCATION_TEXT_CHARS = 20;

function ctx(contextWindow: number, maxTokens: number): ExtensionContext {
	return { getContextUsage: () => ({ contextWindow }), model: { maxTokens } } as unknown as ExtensionContext;
}

function truncated(output: number, totalTokens: number) {
	return {
		role: "assistant",
		stopReason: "length",
		content: "x".repeat(50),
		usage: {
			input: 0,
			cacheRead: 0,
			cacheWrite: 0,
			output,
			totalTokens,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

test("undeclared output cap with room to repeat the truncated output plans a follow-up, not a conservative stop", () => {
	const message = truncated(16_384, 106_474); // the live svea shape: 41% of a 256k window
	const pressure = classifyContextPressure(ctx(256_000, 0), message);
	assert.equal(pressure, "has-headroom");
	assert.equal(classifyGeneratedProgress(message, MIN_TRUNCATION_TEXT_CHARS), "substantial");
	assert.equal(planLengthRecovery({ progress: "substantial", pressure }), "follow-up-now");
});

test("undeclared output cap without room to repeat the truncated output asks for compaction first", () => {
	const message = truncated(16_384, 245_000); // 11k remaining, below what the response just produced
	const pressure = classifyContextPressure(ctx(256_000, 0), message);
	assert.equal(pressure, "needs-compaction");
	assert.equal(planLengthRecovery({ progress: "substantial", pressure }), "compact-then-follow-up");
});

test("undeclared output cap with no reported output stays unknown and stops conservatively", () => {
	const message = truncated(0, 106_474);
	assert.equal(classifyContextPressure(ctx(256_000, 0), message), "unknown");
});

test("a declared output cap keeps the existing rule: headroom must fit the declared ceiling", () => {
	assert.equal(classifyContextPressure(ctx(256_000, 16_384), truncated(16_384, 106_474)), "has-headroom");
	assert.equal(classifyContextPressure(ctx(256_000, 16_384), truncated(4_000, 245_000)), "needs-compaction");
});
