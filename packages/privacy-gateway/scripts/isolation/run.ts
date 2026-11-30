/**
 * The isolation suite: for each cell (one AI tool on one operating system) the read test from
 * where the AI's commands run, the roundabout routes, failing closed, and the network.
 * `node packages/privacy-gateway/scripts/isolation/run.ts <cell>|all`. `all` runs the cells of
 * the system it runs on. Exit 0 only when every gating row passed.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  CLAUDE_FOLDER,
  CODEX_FOLDER,
  GEMINI_FOLDER,
  type ToolFolder,
  unclassifiedEntries,
} from "../../src/copy/records.ts";
import { type Cell, HERE, type Row, table, thisSystem } from "./shared.ts";

const asked = process.argv[2];
const folder = NodePath.join(HERE, "cells");
const names = NodeFS.readdirSync(folder)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => name.slice(0, -3))
  .toSorted();
if (asked === undefined || (asked !== "all" && !names.includes(asked))) {
  console.error(`usage: run.ts <${names.join("|")}|all>`);
  process.exit(2);
}
const cells: Array<Cell> = [];
for (const name of asked === "all" ? names : [asked]) {
  const loaded = (await import(
    NodeURL.pathToFileURL(NodePath.join(folder, `${name}.ts`)).href
  )) as {
    cell: Cell;
  };
  if (asked === "all" && loaded.cell.system !== thisSystem()) continue;
  cells.push(loaded.cell);
}
let failed = 0;
for (const cell of cells) {
  if (cell.system !== thisSystem()) {
    console.error(`${cell.name} runs on ${cell.system}, not ${thisSystem()}.`);
    process.exit(2);
  }
  const began = Date.now();
  let rows: ReadonlyArray<Row>;
  try {
    rows = await cell.run();
  } catch (cause) {
    rows = [{ item: 3, check: "the cell ran", verdict: "fail", detail: String(cause) }];
  }
  console.log(table(cell.name, rows));
  console.log(`(${((Date.now() - began) / 1000).toFixed(0)} s)`);
  failed += rows.filter((row) => row.verdict === "fail").length;
}
// Not gating: what each tool's own folder on this computer holds that is on neither list in
// `records.ts`. A new version of a tool adds entries; one that holds past chats goes on the list.
const home = NodeOS.homedir();
const folders: ReadonlyArray<readonly [string, string, ToolFolder, string?]> = [
  ["Claude Code", process.env.CLAUDE_CONFIG_DIR || NodePath.join(home, ".claude"), CLAUDE_FOLDER],
  ["Codex", process.env.CODEX_HOME || NodePath.join(home, ".codex"), CODEX_FOLDER],
  ["Gemini", NodePath.join(home, ".gemini"), GEMINI_FOLDER],
  ["Gemini", NodePath.join(home, ".gemini", "antigravity"), GEMINI_FOLDER, "antigravity/"],
];
console.log("\nEntries of the tools' own folders on no list in records.ts (report only):");
for (const [tool, path, folder, prefix = ""] of folders) {
  let names: ReadonlyArray<string>;
  try {
    names = NodeFS.readdirSync(path).map((name) => `${prefix}${name}`);
  } catch {
    continue;
  }
  const found = unclassifiedEntries(folder, names).filter((name) => name !== "antigravity");
  console.log(`  ${tool}, ${path}: ${found.length === 0 ? "none" : found.join(", ")}`);
}
process.exit(failed === 0 ? 0 : 1);
