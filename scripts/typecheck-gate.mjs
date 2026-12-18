#!/usr/bin/env node
/**
 * Typecheck gate for CI. The codebase still carries older type errors (being paid down in
 * Stage 4C), so CI cannot demand zero yet. Instead it fails when the count goes UP:
 * new code must not add type errors. Lower the baseline as errors are fixed.
 *
 *   node scripts/typecheck-gate.mjs            # check against .typecheck-baseline
 *   node scripts/typecheck-gate.mjs --update   # after fixing errors: write the new count
 */
import { spawnSync } from "child_process";
import fs from "fs";

const BASELINE_FILE = ".typecheck-baseline";
const res = spawnSync(
  process.execPath,
  ["--max-old-space-size=6144", "node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
);
const lines = `${res.stdout}\n${res.stderr}`.split(/\r?\n/).filter((l) => /error TS\d+/.test(l));
const count = lines.length;
const baseline = Number(fs.existsSync(BASELINE_FILE) ? fs.readFileSync(BASELINE_FILE, "utf8").trim() : "0");

if (process.argv.includes("--update")) {
  fs.writeFileSync(BASELINE_FILE, `${count}\n`);
  console.log(`Baseline updated: ${baseline} -> ${count}`);
  process.exit(0);
}

console.log(`Type errors: ${count} (baseline ${baseline})`);
if (count > baseline) {
  console.error(`\n${count - baseline} new type error(s). Fix them before merging. Errors:`);
  for (const l of lines.slice(0, 200)) console.error(l);
  process.exit(1);
}
if (count < baseline) {
  console.log(`Nice: ${baseline - count} fewer than the baseline. Run "node scripts/typecheck-gate.mjs --update" to lock it in.`);
}
