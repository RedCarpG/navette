#!/usr/bin/env node
// Refuse to push if any tracked file mentions a word from the local, untracked
// private-word list (.private-words, or the file named by NAVETTE_PRIVATE_WORDS).
// One word or phrase per line; lines starting with # are ignored; matching is
// case-insensitive. The list itself never enters git.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const listPath = process.env.NAVETTE_PRIVATE_WORDS || ".private-words";
if (!existsSync(listPath)) {
  console.warn(`check-private: no ${listPath}; skipping (create it to guard personal words).`);
  process.exit(0);
}
const words = readFileSync(listPath, "utf8")
  .split(/\r?\n/).map((w) => w.trim()).filter((w) => w && !w.startsWith("#"));
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const hits = [];
for (const file of files) {
  let text;
  try { text = readFileSync(file, "utf8").toLowerCase(); } catch { continue; }
  for (const w of words) if (text.includes(w.toLowerCase())) hits.push(`${file}: "${w}"`);
}
if (hits.length) {
  console.error("check-private: personal words found in tracked files:\n  " + hits.join("\n  "));
  process.exit(1);
}
console.log(`check-private: ${files.length} files clean (${words.length} words).`);
