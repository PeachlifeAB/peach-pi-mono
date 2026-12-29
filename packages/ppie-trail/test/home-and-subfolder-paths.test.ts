import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HookEvent, HookInput } from "../src/hook-process.ts";
import { createHarness, realWhich } from "./harness.ts";

const made: string[] = [];

function makeTempDir(prefix: string) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	made.push(dir);
	return dir;
}

function writeGraph(dir: string) {
	const file = path.join(dir, ".trail", "cache", ".graph", "wiring.json");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "{}\n");
	fs.writeFileSync(path.join(dir, ".trail", "cache", "INDEX.md"), "# index\n");
}

afterEach(() => {
	while (made.length) fs.rmSync(made.pop() as string, { recursive: true, force: true });
});

const builds = (harness: ReturnType<typeof createHarness>) =>
	harness.spawns.filter((spawn) => spawn.args[0] === "build");

describe("home directory git repos", () => {
	it("does not build when started directly in a git-tracked home directory", async () => {
		const home = makeTempDir("ppie-trail-home-");
		fs.mkdirSync(path.join(home, ".git"));
		const harness = createHarness({ cwd: home, homeDir: home, buildWaitMs: 500 });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
		expect(harness.status.join(" ")).not.toContain("indexing");
	});

	it("does not build when started in a plain folder below a git-tracked home directory", async () => {
		const home = makeTempDir("ppie-trail-home-");
		fs.mkdirSync(path.join(home, ".git"));
		const notes = path.join(home, "Documents", "notes");
		fs.mkdirSync(notes, { recursive: true });
		const harness = createHarness({ cwd: notes, homeDir: home, buildWaitMs: 500 });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
		expect(harness.status.join(" ")).not.toContain("indexing");
	});

	it("matches symlinked spellings of the home directory using real paths", async () => {
		const realHome = makeTempDir("ppie-trail-real-home-");
		fs.mkdirSync(path.join(realHome, ".git"));
		const linkParent = makeTempDir("ppie-trail-link-parent-");
		const linkedHome = path.join(linkParent, "home-link");
		fs.symlinkSync(realHome, linkedHome);
		const notes = path.join(realHome, "Documents", "notes");
		fs.mkdirSync(notes, { recursive: true });
		const harness = createHarness({ cwd: notes, homeDir: linkedHome, buildWaitMs: 500 });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
		expect(harness.status.join(" ")).not.toContain("indexing");
	});

	it("still uses an index that already exists in a git-tracked home directory", async () => {
		const home = makeTempDir("ppie-trail-home-indexed-");
		fs.mkdirSync(path.join(home, ".git"));
		writeGraph(home);
		const harness = createHarness({
			cwd: home,
			homeDir: home,
			exec: realWhich,
			hooks: async (event) => (event === "session-start" ? { context: "This repo is indexed by trail" } : {}),
		});
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
		const turn = await harness.emit("before_agent_start", { systemPrompt: "BASE", prompt: "hi" });
		expect(turn?.systemPrompt).toContain("This repo is indexed by trail");
	});
});

describe("subfolder tool hook paths and working directory", () => {
	async function setupSubfolder() {
		const root = makeTempDir("ppie-trail-sub-");
		fs.mkdirSync(path.join(root, ".git"));
		const pkg = path.join(root, "pkg");
		fs.mkdirSync(pkg, { recursive: true });
		fs.writeFileSync(path.join(root, "x.py"), "ROOT_FILE = 1\n");
		fs.writeFileSync(path.join(pkg, "x.py"), "PKG_FILE = 2\n");
		const seen: Array<{ event: HookEvent; input: HookInput }> = [];
		const harness = createHarness({
			cwd: pkg,
			exec: realWhich,
			buildWaitMs: 500,
			hooks: async (event, input) => {
				seen.push({ event, input });
				return {};
			},
		});
		const start = harness.emit("session_start");
		await vi.waitFor(() => expect(builds(harness)).toHaveLength(1));
		writeGraph(root);
		builds(harness)[0]?.exit(0);
		await start;
		return { root, pkg, seen, harness };
	}

	it("resolves a relative read path from the subfolder instead of the repo root", async () => {
		const { root, pkg, seen, harness } = await setupSubfolder();
		await harness.emit("tool_result", {
			toolName: "read",
			toolCallId: "t1",
			input: { path: "x.py" },
			content: [{ type: "text", text: "PKG_FILE = 2" }],
			isError: false,
		});
		const call = seen.find((entry) => entry.event === "tool-savings");
		expect(call?.input.cwd).toBe(pkg);
		expect(call?.input.tool_input?.file_path).toBe(path.join(pkg, "x.py"));
		expect(call?.input.tool_input?.file_path).not.toBe(path.join(root, "x.py"));
	});

	it("resolves a relative edit path from the subfolder instead of the repo root", async () => {
		const { root, pkg, seen, harness } = await setupSubfolder();
		await harness.emit("tool_call", {
			toolName: "edit",
			toolCallId: "t2",
			input: { path: "x.py", old_string: "2", new_string: "3" },
		});
		await harness.emit("tool_result", {
			toolName: "edit",
			toolCallId: "t2",
			input: { path: "x.py", old_string: "2", new_string: "3" },
			content: [{ type: "text", text: "edited" }],
			isError: false,
		});
		const pre = seen.find((entry) => entry.event === "pre-edit");
		const post = seen.find((entry) => entry.event === "post-edit");
		expect(pre?.input.cwd).toBe(pkg);
		expect(pre?.input.tool_input?.file_path).toBe(path.join(pkg, "x.py"));
		expect(pre?.input.tool_input?.file_path).not.toBe(path.join(root, "x.py"));
		expect(post?.input.cwd).toBe(pkg);
		expect(post?.input.tool_input?.file_path).toBe(path.join(pkg, "x.py"));
	});

	it("passes the subfolder cwd to a shell command hook", async () => {
		const { root, pkg, seen, harness } = await setupSubfolder();
		await harness.emit("tool_call", {
			toolName: "bash",
			toolCallId: "t3",
			input: { command: "cat x.py" },
		});
		const preBash = seen.find((entry) => entry.event === "pre-bash");
		expect(preBash?.input.cwd).toBe(pkg);
		expect(preBash?.input.cwd).not.toBe(root);
		expect(preBash?.input.tool_input?.command).toBe("cat x.py");
	});
});
