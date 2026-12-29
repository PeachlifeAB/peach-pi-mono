import { describe, expect, it } from "vitest";
import { appendToolResultText } from "../src/hook-events.ts";
import type { HookEvent, HookInput, HookReply, HookRunner } from "../src/hook-process.ts";
import { createHarness, realWhich } from "./harness.ts";

function integration(replies: Partial<Record<HookEvent, HookReply>>, fail?: HookEvent) {
	const calls: { event: HookEvent; input: HookInput }[] = [];
	const hooks: HookRunner = async (event, input) => {
		calls.push({ event, input });
		if (event === fail) throw new Error("fixture hook failure");
		return replies[event] ?? {};
	};
	return { harness: createHarness({ exec: realWhich, hooks }), calls };
}

describe("Pi hook lifecycle", () => {
	it("adds upstream context once and shows notices", async () => {
		const { harness, calls } = integration({
			"session-start": { context: "standing guidance", notice: "ready" },
			prompt: { context: "prompt guidance" },
		});
		await harness.emit("session_start");
		await harness.emit("input", { text: "update values", source: "interactive" });
		const result = await harness.emit("before_agent_start", { prompt: "update values", systemPrompt: "base" });
		expect(result?.systemPrompt).toContain("standing guidance\n\nprompt guidance");
		expect(calls.filter((call) => call.event === "prompt")).toHaveLength(1);
		expect(harness.notices).toContain("ready");
		expect(calls.every((call) => !("transcript_path" in call.input))).toBe(true);
	});

	it("uses systemPromptOptions.sections for standing session guidance and message for per-turn context", async () => {
		const { harness } = integration({
			"session-start": { context: "standing guidance" },
			prompt: { context: "turn-1 prompt guidance" },
		});
		await harness.emit("session_start");
		await harness.emit("input", { text: "update values", source: "interactive" });
		const sections1: Record<string, string> = {};
		const res1 = await harness.emit("before_agent_start", {
			prompt: "update values",
			systemPrompt: "base",
			systemPromptOptions: { sections: sections1 },
		});
		expect(res1?.systemPrompt).toBeUndefined();
		expect(sections1.trail_session).toBe("standing guidance");
		expect(res1?.message).toEqual({
			customType: "trail-context",
			content: "turn-1 prompt guidance",
			display: false,
		});

		// Turn 2: standing guidance remains identical in sections without forcing systemPrompt
		const sections2: Record<string, string> = {};
		const res2 = await harness.emit("before_agent_start", {
			systemPrompt: "base",
			systemPromptOptions: { sections: sections2 },
		});
		expect(res2).toBeUndefined();
		expect(sections2.trail_session).toBe("standing guidance");
	});

	it("blocks a shell command when upstream denies it", async () => {
		const { harness } = integration({ "pre-bash": { block: "run trail check" } });
		await harness.emit("session_start");
		expect(await harness.emit("tool_call", { toolName: "bash", input: { command: "git commit" } })).toEqual({
			block: true,
			reason: "run trail check",
		});
	});

	it("fails closed when the command guard cannot run", async () => {
		const { harness } = integration({}, "pre-bash");
		await harness.emit("session_start");
		const result = await harness.emit("tool_call", { toolName: "bash", input: { command: "git commit" } });
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("fixture hook failure");
		expect(harness.notices.at(-1)).toContain("fixture hook failure");
	});

	it("delivers learnings before edits and overlap context after edits", async () => {
		const { harness } = integration({
			"pre-edit": { context: "read this learning before editing" },
			"post-edit": { context: "teammate overlap" },
		});
		await harness.emit("session_start");
		const edit = { toolName: "replace", input: { path: "values.ts" }, content: [{ type: "text", text: "changed" }] };
		expect((await harness.emit("tool_call", edit))?.reason).toContain("before editing");
		expect((await harness.emit("tool_result", edit))?.content.at(-1).text).toContain("teammate overlap");
	});

	it("preserves structuredContent when post-edit appends context or fails", async () => {
		const structured = { text: "ok", lines: [{ anchor: "L1#cd", text: "export {};" }] };
		const ok = integration({ "post-edit": { context: "teammate overlap" } });
		await ok.harness.emit("session_start");
		const okResult = await ok.harness.emit("tool_result", {
			toolName: "replace",
			input: { path: "values.ts" },
			content: [{ type: "text", text: "ok" }],
			structuredContent: structured,
		});
		expect(okResult?.content.at(-1).text).toContain("teammate overlap");
		expect(okResult?.structuredContent).toEqual(structured);

		const failing = integration({}, "post-edit");
		await failing.harness.emit("session_start");
		const failResult = await failing.harness.emit("tool_result", {
			toolName: "replace",
			input: { path: "values.ts" },
			content: [{ type: "text", text: "ok" }],
			structuredContent: structured,
		});
		expect(failResult?.content.at(-1).text).toContain("fixture hook failure");
		expect(failResult?.structuredContent).toEqual(structured);
	});

	it("continues a blocked stop and dispatches shutdown", async () => {
		const { harness, calls } = integration({
			stop: { block: "complete the required step" },
			statusline: { status: "Trail upstream status" },
		});
		await harness.emit("session_start");
		await harness.emit("agent_end", { messages: [] });
		expect(harness.messages.at(-1)).toEqual({
			message: { customType: "trail-hook", content: "complete the required step", display: false },
			options: { triggerTurn: true },
		});
		expect(harness.status.at(-1)).toBe("Trail upstream status");
		await harness.emit("session_shutdown");
		expect(calls.at(-1)?.event).toBe("session-end");
	});
});

describe("appendToolResultText", () => {
	it("joins Trail's note onto a single text block after a blank line", () => {
		const result = appendToolResultText({ content: [{ type: "text", text: "original" }] }, "trail note");
		expect(result.content).toHaveLength(1);
		expect(result.content[0]).toEqual({ type: "text", text: "original\n\ntrail note" });
	});

	it("keeps the block count unchanged when multiple blocks end with text", () => {
		const result = appendToolResultText(
			{ content: [{ type: "image" }, { type: "text", text: "first" }] },
			"trail note",
		);
		expect(result.content).toHaveLength(2);
		expect(result.content[0]).toEqual({ type: "image" });
		expect(result.content[1]).toEqual({ type: "text", text: "first\n\ntrail note" });
	});

	it("adds a new text block when the last block is an image", () => {
		const result = appendToolResultText(
			{ content: [{ type: "text", text: "first" }, { type: "image" }] },
			"trail note",
		);
		expect(result.content).toHaveLength(3);
		expect(result.content[2]).toEqual({ type: "text", text: "trail note" });
	});

	it("keeps structuredContent unchanged", () => {
		const structured = { text: "ok", lines: [{ anchor: "L1#ab", text: "export {};" }] };
		const result = appendToolResultText(
			{ content: [{ type: "text", text: "original" }], structuredContent: structured },
			"trail note",
		);
		expect(result.content).toHaveLength(1);
		expect(result.structuredContent).toBe(structured);
	});

	it("appends two notes to the same single text block without adding blocks", () => {
		const structured = { lines: ["a", "b"] };
		const once = appendToolResultText(
			{ content: [{ type: "text", text: "original" }], structuredContent: structured },
			"first note",
		);
		const twice = appendToolResultText(once, "second note");
		expect(twice.content).toHaveLength(1);
		expect(twice.content[0]).toEqual({ type: "text", text: "original\n\nfirst note\n\nsecond note" });
		expect(twice.structuredContent).toBe(structured);
	});
});
