// @ts-nocheck
import { spawn as nodeSpawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createGraphReader } from "./graph.ts";
import { createHookBridge, type HookBridge } from "./hook-bridge.ts";
import { appendToolResultText, createHookEvents } from "./hook-events.ts";
import { type HookRunner, runHook } from "./hook-process.ts";
import {
	DEFAULT_BUILD_WAIT_MS,
	findRepoRoot,
	isHomeOrAncestor,
	startIndexBuild,
	waitForIndexBuild,
} from "./index-build.ts";
import { binaryVersion, loadTrailFormat, versionSkewStatus } from "./installation.ts";
import { registerLocalTodos } from "./local-todos.ts";
import { createPiTrace } from "./pi-trace.ts";
import { ownUntilShutdown, stopWatching, supervisedExec } from "./process-supervision.ts";
import { registerTrailTool } from "./tool.ts";

const MIN_PROMPT_CHARS = 12;
export default function (
	pi: any,
	dependencies: {
		hooks: (root: string, resolveProjectDir?: (cwd: string) => string) => HookRunner | undefined;
		formatRoots?: readonly string[];
		exec?: (command: string, args: string[], options?: object) => Promise<unknown>;
		buildWaitMs?: number;
		homeDir?: string;
	} = {
		hooks: (root, resolveProjectDir) => (event, input) =>
			runHook(root, event, input, process.env, resolveProjectDir?.(input.cwd) ?? input.cwd),
	},
) {
	const exec = dependencies.exec ?? supervisedExec;
	const buildWaitMs = dependencies.buildWaitMs ?? DEFAULT_BUILD_WAIT_MS;
	let upstream: HookBridge | undefined;
	let installedRoot: string | undefined;
	let activeRepoRoot: string | null = null;
	let buildBlockedAtHome = false;
	const rootFor = (cwd: string) =>
		fs.existsSync(indexPath(cwd)) || hasGraph(cwd)
			? cwd
			: buildBlockedAtHome
				? cwd
				: (activeRepoRoot ?? findRepoRoot(cwd) ?? cwd);
	const trace = createPiTrace(pi, () => installedRoot);
	const upstreamEvents = createHookEvents(pi, () => upstream, trace, rootFor);
	let totalTokensSaved = 0;
	let trailFormat: any = null;

	let rootVersion: string | null = null;
	let binaryVersionSeen: string | null = null;
	let session: any = { injectedPointers: [], nudges: 0 };
	let oriented = false;
	let orientationBlock: string | null = null;
	let buildFailed = false;
	let pendingStartAfterBuild = false;
	let activeScope: string | null = null;

	const spawn = pi.spawn ?? nodeSpawn;

	function abbreviate(n: number, decimals = 0): string {
		if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
		if (n >= 10_000) return `${(n / 1000).toFixed(decimals).replace(/\.0$/, "")}k`;
		return n.toLocaleString("sv-SE");
	}

	function updateStatusline(ctx: any) {
		if (!ctx?.ui) return;
		const cwd = ctx?.cwd || process.cwd();
		const root = rootFor(cwd);
		const segments = ["🌱 trail"];
		if (!hasGraph(root)) {
			if (buildBlockedAtHome) return;
			segments.push(buildFailed ? "build failed — run trail build" : "indexing…");
		} else {
			const counts = graphCounts(root);
			if (counts) segments.push(`${abbreviate(counts.nodes, 1)} nodes / ${abbreviate(counts.edges, 1)} edges`);
		}
		const skew = versionSkewStatus(rootVersion, binaryVersionSeen);
		if (skew) segments.push(skew);
		if (totalTokensSaved > 0) segments.push(`~${abbreviate(totalTokensSaved)} saved`);
		ctx.ui.setStatus("ppie-trail", segments.join(" · "));
	}
	let mapDirFor: ((cwd: string) => string) | undefined;
	const trailDir = (cwd: string) => mapDirFor?.(cwd) ?? path.join(cwd, ".trail", "cache");
	const { graphCounts, blastRadius, staleBanner, scopeOf } = createGraphReader(trailDir, () => trailFormat);
	const indexPath = (cwd: string) => path.join(trailDir(cwd), "INDEX.md");

	const hasGraph = (cwd: string) =>
		fs.existsSync(path.join(trailDir(cwd), ".graph", "wiring.json")) ||
		fs.existsSync(path.join(trailDir(cwd), "workspace.json"));
	async function runTrail(cwd: string, args: string[]) {
		try {
			return await exec("trail", args, { timeout: 15000, cwd });
		} catch {
			return null;
		}
	}

	function launchBuild(repoRoot: string, done: (ok: boolean) => void): void {
		let build: any;
		try {
			build = spawn("trail", ["build", repoRoot], { stdio: "ignore" });
		} catch {
			done(false);
			return;
		}
		if (typeof build?.pid === "number") ownUntilShutdown(build.pid);
		build.on("exit", (code: number | null) => {
			if (typeof build?.pid === "number") stopWatching(build.pid);
			done(code === 0 && hasGraph(repoRoot));
		});
		build.on("error", () => {
			if (typeof build?.pid === "number") stopWatching(build.pid);
			done(false);
		});
	}

	pi.on("session_start", async (_event: any, ctx: any) => {
		totalTokensSaved = 0;
		session = { injectedPointers: [], nudges: 0 };
		oriented = false;
		orientationBlock = null;
		pendingStartAfterBuild = false;
		activeScope = null;
		const cwd = ctx?.cwd || process.cwd();
		const detectedRoot = findRepoRoot(cwd);
		const homeRepo = detectedRoot !== null && isHomeOrAncestor(detectedRoot, dependencies.homeDir);
		activeRepoRoot = detectedRoot;
		buildBlockedAtHome = false;

		const loaded = await loadTrailFormat(cwd, exec, dependencies.formatRoots);
		installedRoot = loaded?.root;
		await registerLocalTodos(pi, installedRoot);
		trailFormat = loaded?.format ?? null;
		mapDirFor = loaded?.mapDirFor;
		const hookRunner = loaded?.root ? dependencies.hooks(loaded.root, rootFor) : undefined;
		upstream = hookRunner ? createHookBridge(hookRunner) : undefined;
		rootVersion = loaded?.rootVersion ?? null;
		binaryVersionSeen = await binaryVersion(exec);

		const repoRoot = activeRepoRoot;
		if (!fs.existsSync(indexPath(cwd)) && repoRoot && !hasGraph(repoRoot)) {
			if (homeRepo) {
				// Never index a home directory (or ancestor) dotfiles repo; behave as outside Git.
				activeRepoRoot = null;
				buildBlockedAtHome = true;
			} else {
				buildFailed = false;
				const build = startIndexBuild(
					repoRoot,
					(done) => launchBuild(repoRoot, done),
					(ok) => {
						buildFailed = !ok;
						if (!ok) pendingStartAfterBuild = false;
						updateStatusline(ctx);
					},
				);
				const outcome = await waitForIndexBuild(build, buildWaitMs);
				if (outcome === "timeout" && !hasGraph(repoRoot)) pendingStartAfterBuild = true;
			}
		}
		updateStatusline(ctx);
		if (upstream) await upstreamEvents.start(ctx);
	});

	pi.on("before_agent_start", async (event: any, ctx: any) => {
		const cwd = ctx?.cwd || process.cwd();
		const root = rootFor(cwd);
		if (pendingStartAfterBuild && hasGraph(root)) {
			pendingStartAfterBuild = false;
			if (upstream) await upstreamEvents.start(ctx);
		}
		if (upstream) return upstreamEvents.beforeAgent(event, ctx);

		updateStatusline(ctx);
		if (!trailFormat || !fs.existsSync(indexPath(root))) return;
		const sections =
			event?.systemPromptOptions && "sections" in event.systemPromptOptions
				? event.systemPromptOptions.sections
				: undefined;
		let firstOrientation: string | null = null;
		if (!oriented) {
			oriented = true;
			try {
				const index = fs.readFileSync(indexPath(root), "utf8");
				orientationBlock = trailFormat.formatOrientation(
					index,
					undefined,
					staleBanner(root),
					0,
					false,
					"",
					path.relative(cwd, trailDir(root)),
				);
				firstOrientation = orientationBlock;
			} catch {}
		}
		let pack: string | null = null;
		const prompt = String(event?.prompt ?? "").trim();
		if (prompt.length >= MIN_PROMPT_CHARS) {
			const scope = activeScope ? ["--in", activeScope] : [];
			const res = await runTrail(root, ["ask", prompt, root, "--json", "-n", "3", ...scope]);
			if (res?.stdout) {
				try {
					pack = trailFormat.relevantRetrieval(JSON.parse(res.stdout), session) || null;
				} catch {}
			}
		}
		if (sections) {
			if (orientationBlock) sections.trail_orientation = orientationBlock;
			if (pack) return { message: { customType: "trail-retrieval", content: pack, display: false } };
			return;
		}
		const blocks = [firstOrientation, pack].filter(Boolean);
		if (!blocks.length) return;
		return { systemPrompt: `${event.systemPrompt}\n\n${blocks.join("\n\n")}` };
	});

	pi.on("tool_result", async (event: any, ctx: any) => {
		if (upstream) return upstreamEvents.afterTool(event, ctx);
		if (!Array.isArray(event?.content)) return;

		if (!event.isError) {
			const cwd = ctx?.cwd || process.cwd();
			const file = String(event?.input?.path ?? "");
			if (file) activeScope = scopeOf(cwd, file) ?? activeScope;
			const report = file && blastRadius(cwd, file);
			if (report) {
				return appendToolResultText(event, report);
			}
		}
		for (const item of event.content) {
			if (item?.type === "text" && typeof item.text === "string") {
				const match = item.text.match(/\[trail\] tokens saved ≈ (\d+[\d,]*)/i);
				if (match) {
					const count = parseInt(match[1].replace(/,/g, ""), 10);
					if (!Number.isNaN(count)) {
						totalTokensSaved += count;
						updateStatusline(ctx);
					}
				}
			}
		}
	});
	registerTrailTool(pi, exec, () => installedRoot);
}
