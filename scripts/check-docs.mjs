import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const docs = ["AGENTS.md", "ARCHITECTURE.md", "README.md"];
const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
const [plan] = JSON.parse(
	execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], { encoding: "utf8" }),
);
const packed = plan.files.map((file) => file.path);
for (const files of [tracked, packed]) {
	assert.deepEqual(files.filter((path) => /\.md$/i.test(path)).sort(), docs);
	assert.ok(files.includes("LICENSE"));
	for (const file of docs) {
		const content = readFileSync(file, "utf8");
		for (const [, url] of content.matchAll(/\]\(([^)]+)\)/g)) {
			if (url.startsWith("https://")) continue;
			const target = posix.normalize(url.split("#")[0] || file);
			assert.ok(files.includes(target), `${file} links to missing ${target}`);
		}
	}
}
console.log("All three documents, their local links and the license are present in Git and the npm package.");
