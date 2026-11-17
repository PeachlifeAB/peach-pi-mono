import { basename } from "node:path";

export function nodeExecutable(execPath = process.execPath): string {
	const executable = basename(execPath).toLowerCase();
	return executable === "node" || executable === "node.exe" || executable === "nodejs" || executable === "nodejs.exe"
		? execPath
		: "node";
}
