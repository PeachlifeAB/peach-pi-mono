import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, realWhich } from "./harness.ts";

const made: string[] = [];

/**
 * A repo directory, optionally carrying a trail graph. The artifacts are the
 * ones upstream's `hasTrailIndex` tests (graph/root.ts:23): a built repo's
 * wiring graph, or a workspace parent's children index.
 */
function writeGraph(dir: string, artifact = ".graph/wiring.json") {
	const file = path.join(dir, ".trail", "cache", artifact);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "{}\n");
	fs.writeFileSync(path.join(dir, ".trail", "cache", "INDEX.md"), "# index\n");
}

function repo(withGraph: boolean, artifact = ".graph/wiring.json", git: boolean | "file" = true) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ppie-trail-"));
	made.push(dir);
	if (git === true) fs.mkdirSync(path.join(dir, ".git"));
	if (git === "file") fs.writeFileSync(path.join(dir, ".git"), "gitdir: /somewhere/worktrees/wt\n");
	if (withGraph) writeGraph(dir, artifact);
	return dir;
}

afterEach(() => {
	while (made.length) fs.rmSync(made.pop() as string, { recursive: true, force: true });
});

const builds = (harness: ReturnType<typeof createHarness>) =>
	harness.spawns.filter((spawn) => spawn.args[0] === "build");

describe("cold build", () => {
	it("starts one build when the repo has no graph", async () => {
		const dir = repo(false);
		const harness = createHarness({ cwd: dir, buildWaitMs: 25 });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(1);
	});

	it("never builds a directory outside a git repo", async () => {
		// Scratch homes — ask-session folders, /tmp, $HOME — are not projects. A
		// build there stamps a stub graph (1 node) into every session and injects
		// an orientation that says "indexed repo", which reads as a lie.
		const dir = repo(false, ".graph/wiring.json", false);
		const harness = createHarness({ cwd: dir });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
	});

	it("names the session's directory, not pi's process cwd", async () => {
		// pi.exec inherits pi's own cwd, so every trail call must name its
		// directory or a session started elsewhere builds the wrong repo.
		const dir = repo(false);
		const harness = createHarness({ cwd: dir, buildWaitMs: 25 });
		await harness.emit("session_start");
		expect(builds(harness)[0]?.args[1]).toBe(dir);
	});

	it("does not build a repo that already has a graph", async () => {
		const dir = repo(true);
		const harness = createHarness({ cwd: dir });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
	});

	it("treats a workspace parent's workspace.json as a graph", async () => {
		// A workspace parent's graph IS its workspace.json — the nodes live in the
		// children — so testing for a wiring graph alone rebuilds it every session.
		const dir = repo(true, "workspace.json");
		const harness = createHarness({ cwd: dir });
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(0);
	});

	it("gives the build no deadline", async () => {
		// A cold build is 24.8s on a 1424-file repo. Any timeout is a guess about
		// the largest repo anyone opens, and exceeding it kills the build silently.
		const dir = repo(false);
		const harness = createHarness({ cwd: dir, buildWaitMs: 25 });
		await harness.emit("session_start");
		const build = builds(harness)[0];
		expect(build?.options?.stdio).toBe("ignore");
		expect(build?.options?.timeout).toBeUndefined();
	});

	it("keeps the child, so its exit can be observed", async () => {
		// Detaching would discard the one event that says the build finished, and
		// an idle session would sit at "indexing…" until the user typed.
		const dir = repo(false);
		const harness = createHarness({ cwd: dir, buildWaitMs: 25 });
		await harness.emit("session_start");
		expect(builds(harness)[0]?.options?.detached).toBeFalsy();
	});

	it("announces nothing; the footer carries the state", async () => {
		const harness = createHarness({ cwd: repo(false), buildWaitMs: 25 });
		await harness.emit("session_start");
		expect(harness.notices).toHaveLength(0);
	});
});

describe("orientation before first turn", () => {
	it("finishes the cold build before session-start so turn 1 has orientation", async () => {
		const dir = repo(false);
		const seen: Array<{ cwd: string; hasIndex: boolean }> = [];
		const harness = createHarness({
			cwd: dir,
			exec: realWhich,
			buildWaitMs: 500,
			hooks: async (event, input) => {
				if (event === "session-start") {
					const hasIndex = fs.existsSync(path.join(dir, ".trail", "cache", "INDEX.md"));
					seen.push({ cwd: input.cwd, hasIndex });
					return hasIndex ? { context: "This repo is indexed by trail" } : {};
				}
				return {};
			},
		});
		const start = harness.emit("session_start");
		await vi.waitFor(() => expect(builds(harness)).toHaveLength(1));
		writeGraph(dir);
		builds(harness)[0]?.exit(0);
		await start;
		expect(seen).toEqual([{ cwd: dir, hasIndex: true }]);
		const turn = await harness.emit("before_agent_start", { systemPrompt: "BASE", prompt: "hi" });
		expect(turn?.systemPrompt).toContain("This repo is indexed by trail");
	});

	it("builds a linked worktree where .git is a file", async () => {
		const dir = repo(false, ".graph/wiring.json", "file");
		const harness = createHarness({ cwd: dir, buildWaitMs: 500 });
		const start = harness.emit("session_start");
		await vi.waitFor(() => expect(builds(harness)).toHaveLength(1));
		expect(builds(harness)[0]?.args[1]).toBe(dir);
		writeGraph(dir);
		builds(harness)[0]?.exit(0);
		await start;
		expect(harness.status.at(-1)).not.toContain("indexing");
	});

	it("walks up from a subfolder to build and orient at the repo root", async () => {
		const dir = repo(false);
		const sub = path.join(dir, "src", "nested");
		fs.mkdirSync(sub, { recursive: true });
		const seenCwds: string[] = [];
		const harness = createHarness({
			cwd: sub,
			exec: realWhich,
			buildWaitMs: 500,
			hooks: async (event, input) => {
				if (event === "session-start") {
					seenCwds.push(input.cwd);
					const hasIndex = fs.existsSync(path.join(dir, ".trail", "cache", "INDEX.md"));
					return hasIndex ? { context: "This repo is indexed by trail" } : {};
				}
				return {};
			},
		});
		const start = harness.emit("session_start");
		await vi.waitFor(() => expect(builds(harness)).toHaveLength(1));
		expect(builds(harness)[0]?.args[1]).toBe(dir);
		writeGraph(dir);
		builds(harness)[0]?.exit(0);
		await start;
		expect(seenCwds).toEqual([dir]);
		const turn = await harness.emit("before_agent_start", { systemPrompt: "BASE", prompt: "hi" });
		expect(turn?.systemPrompt).toContain("This repo is indexed by trail");
	});

	it("returns after the wait limit and orients on the first turn after the build finishes", async () => {
		const dir = repo(false);
		let sessionStarts = 0;
		const harness = createHarness({
			cwd: dir,
			exec: realWhich,
			buildWaitMs: 30,
			hooks: async (event) => {
				if (event === "session-start") {
					sessionStarts++;
					const hasIndex = fs.existsSync(path.join(dir, ".trail", "cache", "INDEX.md"));
					return hasIndex ? { context: "This repo is indexed by trail" } : {};
				}
				return {};
			},
		});
		await harness.emit("session_start");
		expect(builds(harness)).toHaveLength(1);
		expect(sessionStarts).toBe(1);
		const turnWhileBuilding = await harness.emit("before_agent_start", { systemPrompt: "BASE", prompt: "hi" });
		expect(turnWhileBuilding?.systemPrompt ?? "").not.toContain("This repo is indexed by trail");

		writeGraph(dir);
		builds(harness)[0]?.exit(0);
		await new Promise((resolve) => setImmediate(resolve));

		const turnAfterBuild = await harness.emit("before_agent_start", { systemPrompt: "BASE", prompt: "hi" });
		expect(sessionStarts).toBe(2);
		expect(turnAfterBuild?.systemPrompt).toContain("This repo is indexed by trail");
	});

	it("starts normally when trail is missing", async () => {
		const dir = repo(false);
		const harness = createHarness({ cwd: dir, buildWaitMs: 500 });
		const start = harness.emit("session_start");
		await vi.waitFor(() => expect(builds(harness)).toHaveLength(1));
		builds(harness)[0]?.error(Object.assign(new Error("spawn trail ENOENT"), { code: "ENOENT" }));
		await start;
		expect(harness.status.at(-1)).toContain("build failed");
	});

	it("runs only one build when two sessions start together for the same repo", async () => {
		const dir = repo(false);
		const sub = path.join(dir, "packages", "a");
		fs.mkdirSync(sub, { recursive: true });
		const first = createHarness({ cwd: dir, buildWaitMs: 500 });
		const second = createHarness({ cwd: sub, buildWaitMs: 500 });
		const starts = Promise.all([first.emit("session_start"), second.emit("session_start")]);
		await vi.waitFor(() => expect(builds(first)).toHaveLength(1));
		expect(builds(second)).toHaveLength(0);
		writeGraph(dir);
		builds(first)[0]?.exit(0);
		await starts;
		expect(first.status.at(-1)).not.toContain("indexing");
		expect(second.status.at(-1)).not.toContain("indexing");
	});
});

describe("no rebuild after edits", () => {
	it("never rebuilds: every trail query refreshes the graph itself", async () => {
		// Verified against trail 0.16.0 — a symbol appended without a build is
		// found, reporting "[trail] refreshed the graph (1 file changed)".
		const dir = repo(true);
		const harness = createHarness({ cwd: dir });
		await harness.emit("session_start");
		await harness.emit("tool_result", { toolName: "edit", isError: false, content: [] });
		await harness.emit("agent_settled");
		expect(builds(harness)).toHaveLength(0);
		expect(harness.calls.filter((call) => call.args[0] === "build")).toHaveLength(0);
	});
});
