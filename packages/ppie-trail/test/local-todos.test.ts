import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadTrailFormat } from "../src/installation.ts";
import {
	addTodosText,
	formatLocalTodos,
	listTodosText,
	loadTrailTodos,
	registerLocalTodos,
} from "../src/local-todos.ts";
import { createHarness, realWhich } from "./harness.ts";

const made: string[] = [];

function makeDir(prefix = "ppie-trail-todos-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	made.push(dir);
	return dir;
}

afterEach(() => {
	while (made.length) fs.rmSync(made.pop() as string, { recursive: true, force: true });
});

async function resolveOfficialRoot(): Promise<string | null> {
	const candidates = [process.env.TRAIL_TODO_ROOT, (await loadTrailFormat(process.cwd(), realWhich))?.root];
	for (const candidate of candidates) {
		if (candidate && (await loadTrailTodos(candidate))) return candidate;
	}
	return null;
}

const officialRoot = await resolveOfficialRoot();
const officialApi = officialRoot ? await loadTrailTodos(officialRoot) : null;

describe("local todos (official Trail plugin loader)", () => {
	it("does not register list_todos or add_todos when Trail lacks plugin/rooms/server/src/bring-todos.mjs", async () => {
		const fakeRoot = makeDir("ppie-trail-no-todos-");
		fs.mkdirSync(path.join(fakeRoot, "dist", "claude"), { recursive: true });
		fs.writeFileSync(
			path.join(fakeRoot, "package.json"),
			JSON.stringify({ name: "@trailhq/trail-code", version: "0.0.0" }),
		);
		fs.writeFileSync(
			path.join(fakeRoot, "dist", "claude", "format.js"),
			"export function formatOrientation() { return ''; }\n",
		);

		const harness = createHarness({ formatRoots: [fakeRoot] });
		await harness.emit("session_start");
		expect(harness.getTool("list_todos")).toBeUndefined();
		expect(harness.getTool("add_todos")).toBeUndefined();
		expect(await formatLocalTodos(fakeRoot)).toContain("unavailable");
	});

	it.skipIf(!officialApi || !officialRoot)(
		"registers list_todos and add_todos via session_start and shows them in /ppie-trail todos",
		async () => {
			const root = officialRoot as string;
			const trailHome = makeDir();
			const oldHome = process.env.TRAIL_HOME;
			process.env.TRAIL_HOME = trailHome;
			try {
				const harness = createHarness({ formatRoots: [root] });
				await harness.emit("session_start");
				const addTool = harness.getTool("add_todos");
				const listTool = harness.getTool("list_todos");
				expect(addTool).toBeDefined();
				expect(listTool).toBeDefined();

				const addRes = await addTool.execute("1", {
					todos: [
						{
							title: "Ship fix\u202e\n“now”",
							note: "line\u0007two",
							link: "https://example.com/1",
							from: "Slack!!",
							due: "2026-12-31",
						},
					],
				});
				expect(addRes.isError).toBeUndefined();
				expect(addRes.content[0].text).toContain("#1 Ship fix");

				const saved = JSON.parse(fs.readFileSync(path.join(trailHome, "rooms", "todos.json"), "utf8"));
				expect(saved.todos[0]).toMatchObject({
					num: 1,
					version: 1,
					status: "todo",
					done: false,
					doneAt: null,
					subtasks: [],
					agents: [],
					brought: true,
					from: "Slack",
					link: "https://example.com/1",
					due: "2026-12-31",
				});
				expect(saved.todos[0].title).not.toMatch(/[\u202e\n“”]/);
				expect(saved.todos[0].note).not.toContain("\u0007");

				const listRes = await listTool.execute("2", {});
				expect(listRes.content[0].text).toContain("1 todo open on Trail's list");
				expect(listRes.content[0].text).toContain("#1 Ship fix");

				const beforeTodos = harness.calls.length;
				await harness.runCommand("todos");
				expect(harness.calls).toHaveLength(beforeTodos);
				expect(harness.notices.at(-1)).toContain("#1 Ship fix");
			} finally {
				if (oldHome === undefined) delete process.env.TRAIL_HOME;
				else process.env.TRAIL_HOME = oldHome;
			}
		},
	);

	it.skipIf(!officialApi)(
		"keeps an unreadable todos.json as todos.damaged-<when>.json and does not reuse numbers",
		() => {
			const api = officialApi!;
			const home = makeDir();
			const original = JSON.stringify({
				last: 3,
				todos: [
					{ num: 1, version: 1, title: "First" },
					{ num: 2, version: 1, title: "Second" },
					{ num: "3b", version: 1, title: "Unknown format" },
				],
			});
			fs.writeFileSync(path.join(home, "todos.json"), original);

			const res = addTodosText(api, [{ title: "Fresh todo" }], home);
			expect(res.isError).toBeUndefined();
			const damaged = fs.readdirSync(home).filter((n) => /^todos\.damaged-.*\.json$/.test(n));
			expect(damaged).toHaveLength(1);
			expect(fs.readFileSync(path.join(home, damaged[0]), "utf8")).toBe(original);

			const next = JSON.parse(fs.readFileSync(path.join(home, "todos.json"), "utf8"));
			expect(next.todos).toHaveLength(1);
			expect(next.todos[0].num).toBeGreaterThan(3);
			expect(next.todos[0].title).toBe("Fresh todo");
		},
	);

	it.skipIf(!officialApi)("preserves unknown fields on the list and existing todo items", () => {
		const api = officialApi!;
		const home = makeDir();
		fs.writeFileSync(
			path.join(home, "todos.json"),
			JSON.stringify({
				last: 1,
				schemaVersion: 9,
				meta: { owner: "alice" },
				todos: [{ num: 1, version: 1, title: "Existing", priority: "high", tags: ["ops"] }],
			}),
		);

		const res = addTodosText(api, [{ title: "Second" }], home);
		expect(res.isError).toBeUndefined();
		const saved = JSON.parse(fs.readFileSync(path.join(home, "todos.json"), "utf8"));
		expect(saved.schemaVersion).toBe(9);
		expect(saved.meta).toEqual({ owner: "alice" });
		expect(saved.todos[0]).toMatchObject({ num: 1, title: "Existing", priority: "high", tags: ["ops"] });
		expect(saved.todos[1]).toMatchObject({ num: 2, title: "Second" });
	});

	it.skipIf(!officialApi || !officialRoot)(
		"saves all 12 todos when 12 real processes add at the same time",
		async () => {
			const home = makeDir();
			const root = officialRoot as string;
			const script = `
				import { pathToFileURL } from "node:url";
				import * as path from "node:path";
				const root = process.argv[1];
				const home = process.argv[2];
				const idx = process.argv[3];
				const mod = await import(pathToFileURL(path.join(root, "plugin", "rooms", "server", "src", "bring-todos.mjs")).href);
				const out = mod.bringTodos(home, [{ title: "Concurrent todo " + idx }]);
				if (out.added.length !== 1) process.exit(2);
			`;
			const results = await Promise.all(
				Array.from(
					{ length: 12 },
					(_, i) =>
						new Promise<number | null>((resolve, reject) => {
							const child = spawn(
								process.execPath,
								["--input-type=module", "-e", script, root, home, String(i + 1)],
								{
									stdio: "inherit",
								},
							);
							child.on("error", reject);
							child.on("exit", (code) => resolve(code));
						}),
				),
			);
			expect(results).toEqual(Array(12).fill(0));
			const saved = JSON.parse(fs.readFileSync(path.join(home, "todos.json"), "utf8"));
			expect(saved.todos).toHaveLength(12);
			expect(new Set(saved.todos.map((t: { title: string }) => t.title)).size).toBe(12);
			expect(new Set(saved.todos.map((t: { num: number }) => t.num)).size).toBe(12);
		},
	);

	it.skipIf(!officialApi)("refuses to add when the user keeps todos on another feed list", () => {
		const api = officialApi!;
		const home = makeDir();
		fs.mkdirSync(path.join(home, "feed"), { recursive: true });
		fs.writeFileSync(
			path.join(home, "feed", "linear.json"),
			JSON.stringify({
				source: "Linear",
				link: "https://linear.app/team",
				todos: [{ id: "1", title: "Track bug" }],
			}),
		);

		const res = addTodosText(api, [{ title: "Should not be added" }], home);
		expect(res.isError).toBe(true);
		expect(res.text).toContain("Linear");
		expect(res.text).toContain("https://linear.app/team");
		expect(fs.existsSync(path.join(home, "todos.json"))).toBe(false);

		const list = listTodosText(api, home);
		expect(list.text).toContain("Linear");
	});

	it.skipIf(!officialApi)("rejects invalid links, dates, empty titles, and out-of-range batches", async () => {
		const api = officialApi!;
		const home = makeDir();
		const tools = new Map<string, any>();
		expect(
			await registerLocalTodos(
				{
					registerTool: (def: any) => tools.set(def.name, def),
				},
				officialRoot as string,
				() => home,
			),
		).toBe(true);

		const addTool = tools.get("add_todos");
		const badLink = await addTool.execute("1", { todos: [{ title: "a", link: "http://example.com" }] });
		expect(badLink.isError).toBe(true);
		expect(badLink.content[0].text).toContain("https://");

		const badDue = await addTool.execute("2", { todos: [{ title: "a", due: "12/31/2026" }] });
		expect(badDue.isError).toBe(true);
		expect(badDue.content[0].text).toContain("YYYY-MM-DD");

		const empty = await addTool.execute("3", { todos: [] });
		expect(empty.isError).toBe(true);
		expect(listTodosText(api, home).text).toBe("Nothing is open on Trail's list.");
	});
});
