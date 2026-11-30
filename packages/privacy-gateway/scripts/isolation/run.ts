/**
 * The isolation suite: for each cell (one AI tool on one operating system) the read test from
 * where the AI's commands run, the roundabout routes, failing closed, and the network.
 * `node packages/privacy-gateway/scripts/isolation/run.ts <cell>|all`. `all` runs the cells of
 * the system it runs on. Exit 0 only when every gating row passed.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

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
process.exit(failed === 0 ? 0 : 1);
