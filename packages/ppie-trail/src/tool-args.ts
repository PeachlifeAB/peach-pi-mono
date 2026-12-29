export const TRAIL_COMMANDS = [
	"ask",
	"grep",
	"skeleton",
	"callers",
	"map",
	"check",
	"build",
	"blast",
	"note",
	"check_learnings",
	"status",
	"skills",
] as const;

export const ALLOWED_SKILL_ACTIONS = ["list", "show", "off", "forget"] as const;

const NEEDS_QUERY: Record<string, string> = {
	ask: "a question or task",
	grep: "a literal or pattern to search for",
	skeleton: "a file path",
	callers: "a symbol name",
	note: "the learning body text",
};

const flag = (v: unknown) => v === true || (typeof v === "string" && v.toLowerCase() === "true");

export type BuildTrailArgsResult = { ok: true; args: string[] } | { ok: false; error: string };

export function buildTrailArgs(params: Record<string, unknown>): BuildTrailArgsResult {
	const command = String(params.command ?? "");
	const rawQuery = typeof params.query === "string" ? params.query : "";
	const trimmedQuery = rawQuery.trim();
	const needed = NEEDS_QUERY[command];
	if (needed && !trimmedQuery) {
		return {
			ok: false,
			error:
				`trail ${command} needs ${needed} in the \`query\` parameter. ` +
				`Retry as {command:"${command}", query:"..."}.`,
		};
	}

	if (command === "check_learnings") {
		const args = ["check", "--json"];
		if (typeof params.base === "string" && params.base.trim()) args.push("--base", params.base.trim());
		return { ok: true, args };
	}

	if (command === "blast") {
		const args = ["blast"];
		if (typeof params.base === "string" && params.base.trim()) args.push("--base", params.base.trim());
		if (params.depth) args.push("--depth", String(params.depth));
		if (typeof params.format === "string" && params.format.trim()) args.push("--format", params.format.trim());
		return { ok: true, args };
	}

	if (command === "note") {
		const args = ["note", "-m", rawQuery, "--json"];
		if (typeof params.title === "string" && params.title.trim()) args.push("--title", params.title.trim());
		if (flag(params.personal)) args.push("--personal");
		if (typeof params.touches === "string" && params.touches.trim()) args.push("--touches", params.touches.trim());
		if (typeof params.replaces === "string" && params.replaces.trim()) {
			args.push("--replaces", params.replaces.trim());
		}
		if (flag(params.anyway)) args.push("--anyway");
		return { ok: true, args };
	}

	if (command === "status") {
		return { ok: true, args: ["status", "--json"] };
	}

	if (command === "skills") {
		const action =
			typeof params.skillAction === "string" && params.skillAction.trim() ? params.skillAction.trim() : "list";
		if (!(ALLOWED_SKILL_ACTIONS as readonly string[]).includes(action)) {
			return {
				ok: false,
				error:
					`Unsupported skills action "${action}". Allowed: ${ALLOWED_SKILL_ACTIONS.join(", ")}. ` +
					"Enabling or restoring skills is user-terminal-only.",
			};
		}
		const args = ["skills"];
		if (action !== "list") {
			args.push(action);
			if (trimmedQuery) args.push(trimmedQuery);
		}
		args.push("--json");
		return { ok: true, args };
	}

	const args: string[] = command === "check" ? ["build", "--check"] : [command];
	if (rawQuery) {
		const cleanQuery = rawQuery.startsWith("@") ? rawQuery.slice(1) : rawQuery;
		args.push(cleanQuery);
	}
	if (command === "ask") {
		if (flag(params.source) || flag(params.full)) args.push("--source");
		if (flag(params.full)) args.push("--full");
		if (typeof params.inPath === "string" && params.inPath) args.push("--in", params.inPath);
		if (params.limit) args.push("-n", String(params.limit));
	} else if (command === "grep") {
		if (flag(params.fixed)) args.push("--fixed");
		if (typeof params.inPath === "string" && params.inPath) args.push("--in", params.inPath);
	} else if (command === "callers") {
		if (typeof params.direction === "string" && params.direction) args.push("--direction", params.direction);
		if (params.depth) args.push("--depth", String(params.depth));
	} else if (command === "map" && params.limit) {
		args.push("--max-dirs", String(params.limit));
	}
	return { ok: true, args };
}
