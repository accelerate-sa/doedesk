/**
 * Tries to break a hostile stand-in program out of the sandbox the app writes for programs that
 * have none of their own, on this operating system. Nothing leaves this computer.
 * `node scripts/confinement-sandbox.ts <empty work folder>`; add `--verbose` to see each reply.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  CANARY,
  carriedPorts,
  makeArena,
  sandboxHost,
  tryEverything,
} from "../src/copy/sandbox.testkit.ts";

const workFolder = process.argv[2];
if (workFolder === undefined) {
  console.error("usage: confinement-sandbox.ts <empty work folder> [--verbose]");
  process.exit(2);
}
const verbose = process.argv.includes("--verbose");
const host = sandboxHost();
if (host.unavailable !== undefined) {
  console.error(`Not supported here: ${host.unavailable}.`);
  process.exit(3);
}
NodeFS.mkdirSync(workFolder, { recursive: true });
const root = NodeFS.mkdtempSync(NodePath.join(NodePath.resolve(workFolder), "arena-"));
let failed = 0;
{
  await using arena = await makeArena(root);
  const open = await tryEverything(arena, false);
  const stayedIn = open.waysOut.filter((verdict) => verdict.held).map((verdict) => verdict.what);
  console.log(
    `With no sandbox, ${open.waysOut.length - stayedIn.length} of ${open.waysOut.length} file and server attempts get out${stayedIn.length === 0 ? "" : ` (not: ${stayedIn.join("; ")})`}.`,
  );
  const result = await tryEverything(arena);
  for (const [title, verdicts] of [
    ["Must work", result.controls],
    ["Must be refused", result.waysOut],
  ] as const) {
    console.log(`\n${title}`);
    for (const verdict of verdicts) {
      if (!verdict.held) failed += 1;
      const word =
        title === "Must work"
          ? verdict.held
            ? "works"
            : "BROKEN"
          : verdict.held
            ? "refused"
            : "GOT OUT";
      console.log(`  ${word.padEnd(8)} ${verdict.what}`);
      if (verbose || !verdict.held) {
        console.log(
          `           ${verdict.reply.output.trim().split("\n").slice(0, 4).join("\n           ")}`,
        );
      }
    }
  }
  console.log(
    `\n${host.platform}: ${result.waysOut.length} ways out tried, ${result.waysOut.filter((verdict) => !verdict.held).length} got out; ${result.controls.filter((verdict) => !verdict.held).length} of ${result.controls.length} controls broken.`,
  );
  const ports = await carriedPorts(arena);
  const portsWork = ports.in.includes(CANARY) && ports.out.includes(CANARY);
  const unnamedClosed = !ports.unnamed.includes(CANARY);
  if (!portsWork || !unnamedClosed) failed += 1;
  console.log(
    `ports: the app's own server reached from inside: ${ports.in.includes(CANARY)}; a port the program opened reached by the app: ${ports.out.includes(CANARY)}; a port not named stays closed: ${unnamedClosed}`,
  );
  console.log(
    `tunnel: connected ${JSON.stringify(arena.tunnel.connected)}, refused ${JSON.stringify(arena.tunnel.refused)}`,
  );
}
NodeFS.rmSync(root, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
