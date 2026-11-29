import type { HookEvent, HookInput, HookReply, HookRunner } from "./hook-process.ts";

export function createHookBridge(run: HookRunner) {
	let sessionContext: string[] = [];
	let turnContext: string[] = [];
	const notices: string[] = [];
	async function invoke(event: HookEvent, input: HookInput) {
		const reply = await run(event, input);
		if (reply.notice) notices.push(reply.notice);
		return reply;
	}
	async function retain(event: HookEvent, input: HookInput, target: "session" | "turn") {
		const reply = await invoke(event, input);
		if (reply.context) {
			if (target === "session") sessionContext.push(reply.context);
			else turnContext.push(reply.context);
		}
		return reply;
	}
	return {
		async start(input: HookInput) {
			sessionContext = [];
			return retain("session-start", input, "session");
		},
		prompt: (input: HookInput) => retain("prompt", input, "turn"),
		async beforeTool(input: HookInput): Promise<HookReply> {
			const shell = input.tool_name === "Bash";
			const edit = input.tool_name === "Edit" || input.tool_name === "Write";
			if (!shell && !edit) return {};
			const reply = await invoke(shell ? "pre-bash" : "pre-edit", input);
			return { ...reply, block: reply.block ?? reply.context };
		},
		async afterTool(input: HookInput): Promise<HookReply> {
			const blocks: string[] = [];
			if (!input.tool_response?.isError && (input.tool_name === "Edit" || input.tool_name === "Write")) {
				const reply = await invoke("post-edit", input);
				if (reply.context) blocks.push(reply.context);
			}
			const savings = await invoke("tool-savings", input);
			if (savings.context) blocks.push(savings.context);
			if (input.tool_response?.isError && input.tool_name === "Bash") {
				const reply = await invoke("post-bash-fail", input);
				if (reply.context) blocks.push(reply.context);
			}
			return { context: blocks.join("\n\n") };
		},
		end: (input: HookInput) => invoke("stop", input),
		shutdown: (input: HookInput) => invoke("session-end", input),
		status: (input: HookInput) => invoke("statusline", input),
		sessionGuidance() {
			return sessionContext.join("\n\n");
		},
		takeTurnContext() {
			const text = turnContext.join("\n\n");
			turnContext = [];
			return text;
		},
		takeContext() {
			const parts = [...sessionContext, ...turnContext];
			sessionContext = [];
			turnContext = [];
			return parts.join("\n\n");
		},
		takeNotices() {
			return notices.splice(0);
		},
	};
}

export type HookBridge = ReturnType<typeof createHookBridge>;
