import { spawn } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { shutdownSupervision, supervisedExec } from "../src/process-supervision.ts";
import { runWorker } from "../src/worker-process.ts";
import { archiveFixtures } from "./fixture-cleanup.ts";

const directories: string[] = [];
afterEach(() => archiveFixtures(directories));

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
		throw error;
	}
}

it.runIf(process.platform !== "win32").each([
	{ outcome: "succeeds", mode: "success" },
	{ outcome: "fails", mode: "failure" },
	{ outcome: "times out", mode: "timeout" },
])(
	"cleans an abandoned SIGTERM-resistant child when its worker $outcome",
	async ({ mode }) => {
		const scratch = path.resolve("../../.gdog/.scratch/trail-child-cleanup");
		mkdirSync(scratch, { recursive: true });
		const cwd = mkdtempSync(path.join(scratch, "worker-"));
		directories.push(cwd);
		const record = path.join(cwd, "descendant.json");
		const fixture = fileURLToPath(new URL("./fixtures/abandoned-worker-child.mjs", import.meta.url));
		try {
			const execution = runWorker(fixture, [mode], JSON.stringify({}), cwd, process.env);
			if (mode === "success") {
				const output = await execution;
				expect(JSON.parse(output)).toEqual(JSON.parse(readFileSync(record, "utf8")));
			} else {
				await expect(execution).rejects.toThrow(mode === "timeout" ? "SIGKILL" : "failed (2)");
			}
			const { pid } = JSON.parse(readFileSync(record, "utf8")) as { pid: number };
			expect(pid).toBeGreaterThan(0);
			await expect.poll(() => isRunning(pid), { timeout: 500 }).toBe(false);
		} finally {
			if (existsSync(record)) {
				const { pid } = JSON.parse(readFileSync(record, "utf8")) as { pid: number };
				if (isRunning(pid)) process.kill(pid, "SIGKILL");
				await expect.poll(() => isRunning(pid), { timeout: 2000 }).toBe(false);
			}
		}
	},
	20000,
);

it("keeps a detached sync child until supervision shuts down", async () => {
	const scratch = path.resolve("../../.gdog/.scratch/trail-child-cleanup");
	mkdirSync(scratch, { recursive: true });
	const cwd = mkdtempSync(path.join(scratch, "sync-"));
	directories.push(cwd);
	const fixture = fileURLToPath(new URL("./fixtures/abandoned-worker-child.mjs", import.meta.url));
	const output = await runWorker(fixture, ["sync"], JSON.stringify({}), cwd, process.env);
	const { pid } = JSON.parse(output) as { pid: number };
	try {
		expect(isRunning(pid)).toBe(true);
		shutdownSupervision();
		await expect.poll(() => isRunning(pid), { timeout: 2000 }).toBe(false);
	} finally {
		if (isRunning(pid)) process.kill(pid, "SIGKILL");
	}
});

it("force-kills a direct command that ignores SIGTERM", async () => {
	const result = await supervisedExec(
		process.execPath,
		["-e", "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"],
		{ timeout: 200 },
	);
	expect(result.killed).toBe(true);
	expect(result.code).not.toBe(0);
});

it.runIf(process.platform !== "win32")("kills a child after its owner exits", async () => {
	const sleeper = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"], {
		detached: true,
		stdio: "ignore",
	});
	sleeper.unref();
	const owner = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
	const watchdog = fileURLToPath(new URL("../src/owner-watchdog.mjs", import.meta.url));
	const watcher = spawn(process.execPath, [watchdog, String(sleeper.pid), String(owner.pid)], {
		detached: true,
		stdio: "ignore",
	});
	watcher.unref();
	try {
		process.kill(owner.pid ?? 0, "SIGKILL");
		await expect.poll(() => isRunning(sleeper.pid ?? 0), { timeout: 2000 }).toBe(false);
	} finally {
		for (const pid of [sleeper.pid, watcher.pid]) if (pid && isRunning(pid)) process.kill(pid, "SIGKILL");
	}
});

it("runs the hook worker from an installed node_modules path", async () => {
	const scratch = fileURLToPath(new URL("../../../.gdog/.scratch/", import.meta.url));
	mkdirSync(scratch, { recursive: true });
	const cwd = mkdtempSync(path.join(scratch, "installed-worker-"));
	directories.push(cwd);
	const installed = path.join(cwd, "node_modules", "@peachlife", "ppie-trail", "src");
	mkdirSync(installed, { recursive: true });
	const worker = path.join(installed, "hook-worker.mjs");
	copyFileSync(fileURLToPath(new URL("../src/hook-worker.mjs", import.meta.url)), worker);
	const module = path.join(cwd, "hook-module.mjs");
	writeFileSync(module, "export const main = (event) => process.stdout.write(event);\n");
	await expect(runWorker(worker, [module, "prompt"], "{}", cwd, process.env)).resolves.toBe("prompt");
});

it.runIf(process.platform !== "win32")("runs the hook worker with Node when the host executable is pi", async () => {
	const scratch = fileURLToPath(new URL("../../../.gdog/.scratch/", import.meta.url));
	mkdirSync(scratch, { recursive: true });
	const cwd = mkdtempSync(path.join(scratch, "packaged-pi-worker-"));
	directories.push(cwd);
	const host = path.join(cwd, "pi");
	writeFileSync(host, "#!/bin/sh\necho 'Error: Unknown option: --require' >&2\nexit 1\n");
	chmodSync(host, 0o755);
	const worker = path.join(cwd, "quiet-worker.mjs");
	writeFileSync(worker, 'process.stdout.write("done");\n');
	const nodeExecPath = process.execPath;
	process.execPath = host;
	try {
		await expect(runWorker(worker, ["prompt"], "{}", cwd, process.env)).resolves.toBe("done");
	} finally {
		process.execPath = nodeExecPath;
	}
});
it.runIf(process.platform !== "win32")(
	"ignores spawn reports left by earlier runs",
	async () => {
		const scratch = path.resolve("../../.gdog/.scratch/trail-child-cleanup");
		mkdirSync(scratch, { recursive: true });
		const cwd = mkdtempSync(path.join(scratch, "stale-report-"));
		directories.push(cwd);
		const worker = path.join(cwd, "quiet-worker.mjs");
		writeFileSync(worker, 'process.stdout.write("done");\n');
		const bystander = spawn("sleep", ["30"], { stdio: "ignore" });
		try {
			const staleReports = [
				{ pid: 1, args: ["node", "sync-run.js"] },
				{ pid: bystander.pid, args: ["node", "stale-worker-child.js"] },
			];
			writeFileSync(path.join(cwd, ".spawn-report.ndjson"), staleReports.map((r) => JSON.stringify(r)).join("\n"));
			await expect(runWorker(worker, [], "{}", cwd, process.env)).resolves.toBe("done");
			expect(isRunning(bystander.pid ?? 0)).toBe(true);
			expect(readdirSync(cwd).sort()).toEqual([".spawn-report.ndjson", "quiet-worker.mjs"]);
		} finally {
			bystander.kill("SIGKILL");
		}
	},
	20000,
);

it("leaves no spawn report in the project directory", async () => {
	const scratch = path.resolve("../../.gdog/.scratch/trail-child-cleanup");
	mkdirSync(scratch, { recursive: true });
	const cwd = mkdtempSync(path.join(scratch, "clean-cwd-"));
	directories.push(cwd);
	const worker = path.join(cwd, "quiet-worker.mjs");
	writeFileSync(worker, 'process.stdout.write("done");\n');
	await expect(runWorker(worker, [], "{}", cwd, process.env)).resolves.toBe("done");
	expect(readdirSync(cwd)).toEqual(["quiet-worker.mjs"]);
});
