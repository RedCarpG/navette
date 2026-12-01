#!/usr/bin/env node
// Publish the current version as a GitHub release with the npm tarball attached.
// Run on your own machine (cloud sessions may not create releases):
//   node scripts/release.mjs            # dry run: build, test, pack, show what would happen
//   node scripts/release.mjs --publish  # create tag v<version> and the release (needs gh)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32", ...opts });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" }).trim();

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const tag = `v${version}`;
const publish = process.argv.includes("--publish");

if (out("git", ["status", "--porcelain"])) throw new Error("working tree not clean");
run("git", ["fetch", "origin", "main"]);
if (out("git", ["rev-parse", "HEAD"]) !== out("git", ["rev-parse", "origin/main"])) throw new Error("HEAD is not origin/main");

const changelog = readFileSync("CHANGELOG.md", "utf8");
const section = changelog.split(/^## /m).find((s) => s.startsWith(`${version}`));
if (!section) throw new Error(`CHANGELOG.md has no "## ${version}" section`);
const notes = section.split("\n").slice(1).join("\n").trim();

run("npm", ["ci"]);
run("npm", ["test"]);
run("node", ["scripts/check-private.mjs"]);
const tgz = out("npm", ["pack", "--silent"]).split("\n").at(-1);
console.log(`\n${tag}: ${tgz}\n\n${notes}\n`);

if (!publish) {
  console.log("dry run; add --publish to create the release");
} else {
  run("gh", ["release", "create", tag, tgz, "--target", out("git", ["rev-parse", "HEAD"]), "--title", tag, "--notes", notes]);
  console.log(`\nuse it with:\n  "navette": "https://github.com/RedCarpG/navette-commute-planner/releases/download/${tag}/${tgz}"`);
}
