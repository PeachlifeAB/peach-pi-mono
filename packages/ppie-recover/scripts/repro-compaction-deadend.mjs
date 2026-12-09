#!/usr/bin/env node
/**
 * Repro: pi compaction dead-end ("Nothing to compact" on a huge session).
 *
 * Finding A: pi's prepareCompaction() returns undefined when the only
 * context messages are swallowed by the keepRecentTokens cut (a single
 * message larger than the budget) — the auto-compaction path then reports
 * "Nothing to compact (session too small)" and the recovery chain treats
 * that as terminal. This script proves the shape against the REAL incident
 * session using pi's own dist code (no reimplementation).
 *
 * Usage:
 *   node scripts/repro-compaction-deadend.mjs [--session <jsonl>] [--pi-dist <dir>] [--keep-recent <n>]
 *
 * Defaults:
 *   --session    auto: largest session file under the incident project dir
 *   --pi-dist    resolved from the repo devDependency (@earendil-works/pi-coding-agent)
 *   --keep-recent from ~/.pi/agent/settings.json (fallback 14000)
 *
 * Exit codes: 0 = dead-end PROVEN (prepareCompaction returned undefined on a
 * huge session), 3 = not reproduced, 1 = script error.
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");

function arg(name, fallback) {
	const i = process.argv.indexOf(`--${name}`);
	return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

// --- resolve pi dist -----------------------------------------------------
const piDistOverride = arg("pi-dist", null);
let piDist;
if (piDistOverride) {
	piDist = piDistOverride;
} else {
	// devDependency resolution; deep paths are blocked by the exports map, so
	// resolve the package root through the "." entry and address files directly.
	const main = import.meta.resolve("@earendil-works/pi-coding-agent");
	piDist = new URL(".. ", new URL(".", main)).href.replace(/\/$/, "");
}
const pkgJson = JSON.parse(readFileSync(join(piDist, "package.json"), "utf8"));

// --- session ----------------------------------------------------------------
const incidentDir = join(
	homedir(),
	".pi/agent/sessions/--Users-davidaberg-Developer-owner-dabvid-realistic-live-audio-video-chat--",
);
const sessionArg = arg("session", null);
let sessionPath;
if (sessionArg) {
	sessionPath = sessionArg;
} else {
	const { readdirSync, statSync } = await import("node:fs");
	sessionPath = readdirSync(incidentDir)
		.filter((f) => f.endsWith(".jsonl") && f !== "chat.jsonl")
		.map((f) => join(incidentDir, f))
		.reduce((a, b) => (statSync(a).size >= statSync(b).size ? a: b));
}
if (!existsSync(sessionPath)) {
	console.error(`session not found: ${sessionPath}`);
	process.exit(1);
}

// --- settings -------------------------------------------------------------------
let keepRecent = Number(arg("keep-recent", null));
if (!Number.isFinite(keepRecent) || keepRecent <= 0) {
	try {
		const settings = JSON.parse(readFileSync(join(homedir(), ".pi/agent/settings.json"), "utf8"));
		keepRecent = settings?.compaction?.keepRecentTokens ?? 14000;
	} catch {
		keepRecent = 14000;
	}
}
const settings = { enabled: true, keepRecentTokens: keepRecent, reserveTokens: 12000 };

// --- load pi internals via direct file URLs (bypass exports map) ---------------
const sessionManagerUrl = pathToFileURL(join(piDist, "dist/core/session-manager.js")).href;
const compactionUrl = pathToFileURL(join(piDist, "dist/core/compaction/compaction.js")).href;
const sm = await import(sessionManagerUrl);
const comp = await import(compactionUrl);

// --- run --------------------------------------------------------------------------------
const content = readFileSync(sessionPath, "utf8");
const entries = sm.parseSessionEntries(content);

// Shape diagnostics, independent of pi internals:
const lines = content.split("\n").filter(Boolean);
const byType = {};
let maxLine = 0;
for (const line of lines) {
	try {
		const o = JSON.parse(line);
		byType[o.type ?? "?"] = (byType[o.type ?? "?"] ?? 0) + 1;
		maxLine = Math.max(maxLine, line.length);
	} catch {}
}

let prepared;
let prepareError = null;
try {
	prepared = comp.prepareCompaction(entries, settings);
} catch (error) {
	prepareError = error;
}

const projectedTokens = (() => {
	try {
		const projection = sm.buildSessionProjection(entries, undefined, undefined);
		return comp.estimateProjectedContextTokens(projection, entries);
	} catch {
		return null;
	}
})();

const verdict = prepared === undefined && !prepareError;
console.log(JSON.stringify({
	piVersion: pkgJson.version,
	sessionPath,
	sessionBytes: Buffer.byteLength(content),
	entryCount: entries.length,
	entryTypes: byType,
	largestRawLineChars: maxLine,
	projectedContextTokens: projectedTokens,
	keepRecentTokens: keepRecent,
	prepareCompaction: prepared === undefined ? "undefined" : "object",
	prepareError: prepareError ? String(prepareError?.message ?? prepareError) : null,
	verdict: verdict ? "DEAD-END-PROVEN" : "not-reproduced",
}, null, 2));
process.exit(verdict ? 0 : 3);