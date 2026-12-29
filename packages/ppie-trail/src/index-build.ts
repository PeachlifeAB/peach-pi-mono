import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Measured on this Mac with trail 0.31.0:
 *   100 files (synthetic):       297 ms cold, 286 ms warm
 *   500 files (synthetic):       390 ms cold, 420 ms warm
 *  1500 files (synthetic):       775 ms cold, 469 ms warm
 *   326 files (peach-pi-mono):   885 ms cold, 520 ms warm
 * 5 s covers typical repos with >3x headroom while bounding the session-start
 * wait on very large repos (e.g. ~25 s cold builds), which keep running in the
 * background and orient the agent on the first turn after completion.
 */
export const DEFAULT_BUILD_WAIT_MS = 5_000;

/**
 * Walk upward from `startDir` looking for `.git` (directory for normal repos,
 * file for linked worktrees and submodules). Returns the repo or worktree root,
 * or `null` outside any Git working tree.
 */
export function findRepoRoot(startDir: string): string | null {
	let dir = path.resolve(startDir);
	while (true) {
		if (fs.existsSync(path.join(dir, ".git"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

function realPath(dir: string): string {
	try {
		return fs.realpathSync(dir);
	} catch {
		return path.resolve(dir);
	}
}

function isSameOrAncestor(candidate: string, target: string): boolean {
	const rel = path.relative(candidate, target);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * True when `dir` is the user's home folder or an ancestor of it, comparing
 * real paths so symlinked spellings of `HOME` still match.
 */
export function isHomeOrAncestor(dir: string, home: string = os.homedir()): boolean {
	if (!home) return false;
	return isSameOrAncestor(realPath(dir), realPath(home));
}

function buildKey(repoRoot: string): string {
	return realPath(repoRoot);
}

type InflightBuild = {
	promise: Promise<boolean>;
	listeners: Set<(ok: boolean) => void>;
};

const inflightBuilds = new Map<string, InflightBuild>();

/**
 * Ensure at most one `trail build` runs per repository root at a time across
 * concurrent sessions in this process. Listeners run synchronously on settle
 * so footers update immediately when the child exits or errors. Failed builds
 * clear the entry so a later session can retry.
 */
export function startIndexBuild(
	repoRoot: string,
	launch: (done: (ok: boolean) => void) => void,
	onSettled: (ok: boolean) => void,
): Promise<boolean> {
	const key = buildKey(repoRoot);
	const existing = inflightBuilds.get(key);
	if (existing) {
		existing.listeners.add(onSettled);
		return existing.promise;
	}
	const listeners = new Set<(ok: boolean) => void>([onSettled]);
	let settle!: (ok: boolean) => void;
	const promise = new Promise<boolean>((resolve) => {
		settle = resolve;
	});
	const entry: InflightBuild = { promise, listeners };
	inflightBuilds.set(key, entry);
	let finished = false;
	const done = (ok: boolean) => {
		if (finished) return;
		finished = true;
		if (inflightBuilds.get(key) === entry) inflightBuilds.delete(key);
		for (const listener of listeners) listener(ok);
		listeners.clear();
		settle(ok);
	};
	try {
		launch(done);
	} catch {
		done(false);
	}
	return promise;
}

/**
 * Wait up to `limitMs` for an index build without cancelling or killing it.
 */
export async function waitForIndexBuild(build: Promise<boolean>, limitMs: number): Promise<"done" | "timeout"> {
	if (limitMs <= 0) return "timeout";
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), limitMs);
	});
	try {
		return await Promise.race([build.then(() => "done" as const), timeout]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}
