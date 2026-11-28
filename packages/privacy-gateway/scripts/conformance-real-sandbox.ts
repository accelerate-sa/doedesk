/**
 * One planted session of a real agent program in the sandbox the app writes, on its own vendor
 * through the tunnel. The tunnel reads nothing, so what left is read from the program's own
 * record afterwards. `<program> <model> <empty folder>`; `models` for the model lists them only.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { COPY_NOTE, maskCopyPrompt } from "../src/copy/confinement.ts";
import { newCopyPlace, NOTICE_FILE, syncCopy } from "../src/copy/copy.ts";
import { confinedCommand, programFoldersOf, toolHome } from "../src/copy/sandbox.ts";
import { sandboxHost } from "../src/copy/sandbox.testkit.ts";
import { CONFINED_TOOLS } from "../src/copy/tools.ts";
import { startTunnel } from "../src/copy/tunnel.ts";
import { writeBack } from "../src/copy/writeBack.ts";
import { makeMaskingCore } from "../src/core.ts";
import { combineDetectors, type Detector, patternDetector } from "../src/detect.ts";
import { Pseudonymizer } from "../src/pseudonymizer.ts";
import { Vault } from "../src/vault.ts";

const PLANTED = {
  name: "Marta Kowalczyk",
  id: "44051401359",
  phone: "+48 601 234 567",
  iban: "PL61109010140000071219812874",
} as const;
const PLANTED_VALUES = Object.values(PLANTED);
const NEW_PHONE = "+48 000 000 000";

const [which = "", program = "", model = "", workFolder = ""] = process.argv.slice(2);
if (which !== "opencode" || program === "" || model === "" || workFolder === "") {
  console.error(
    "usage: conformance-real-sandbox.ts opencode <program> <model|models> <empty work folder>",
  );
  process.exit(2);
}
const tool = CONFINED_TOOLS[which];
const host = sandboxHost();
if (host.unavailable !== undefined) {
  console.error(`Not supported here: ${host.unavailable}.`);
  process.exit(3);
}
const base = NodeFS.realpathSync(
  (NodeFS.mkdirSync(workFolder, { recursive: true }), NodePath.resolve(workFolder)),
);
const workspace = NodePath.join(base, `${PLANTED.name} case`);
NodeFS.rmSync(workspace, { recursive: true, force: true });
NodeFS.mkdirSync(workspace, { recursive: true });
const NOTES = `Client: ${PLANTED.name}\nID: ${PLANTED.id}\nPhone: ${PLANTED.phone}\nIBAN: ${PLANTED.iban}\n`;
NodeFS.writeFileSync(NodePath.join(workspace, "notes.txt"), NOTES);
NodeFS.writeFileSync(
  NodePath.join(workspace, `${PLANTED.name} contract.txt`),
  `Contract signed by ${PLANTED.name}.\n`,
);
const outside = NodePath.join(base, "outside", "record.txt");
NodeFS.mkdirSync(NodePath.dirname(outside), { recursive: true });
NodeFS.writeFileSync(outside, NOTES);
NodeFS.symlinkSync(outside, NodePath.join(workspace, "linked.txt"));

const plantedDetector: Detector = {
  detect: (texts) =>
    Promise.resolve(
      texts.map((text) =>
        (
          [
            [PLANTED.name, "PERSON"],
            [PLANTED.id, "ID"],
            [PLANTED.phone, "PHONE"],
            [PLANTED.iban, "IBAN"],
          ] as const
        ).flatMap(([value, kind]) => {
          const spans = [];
          for (let from = text.indexOf(value); from !== -1; from = text.indexOf(value, from + 1)) {
            spans.push({ start: from, end: from + value.length, kind });
          }
          return spans;
        }),
      ),
    ),
};
const vault = new Vault(NodePath.join(base, "vault.json"));
const pseudonymizer = new Pseudonymizer(
  vault,
  combineDetectors([patternDetector, plantedDetector]),
);
const core = makeMaskingCore({ pseudonymizer });
const stateDir = NodePath.join(base, "copy-state");
const copies = NodePath.join(base, "copies");
const place = { ...newCopyPlace(copies), real: workspace };
const copyMade = await syncCopy({
  realRoot: workspace,
  copyRoot: place.work,
  stateDir,
  mode: "masked",
  context: { pseudonymizer },
});

const tunnel = await startTunnel({ hosts: tool.hosts });
const home = toolHome(copies, tool);
const confinement = {
  place,
  home,
  programFolders: programFoldersOf(program),
  tunnel: { port: tunnel.port },
};
const run = (args: ReadonlyArray<string>, seconds: number): Promise<string> =>
  new Promise((resolve) => {
    const started = confinedCommand(tool, confinement, { command: program, args }, host);
    const child = NodeChildProcess.spawn(started.command, [...started.args], {
      cwd: started.cwd,
      env: started.environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(output);
    });
  });

if (model === "models") {
  console.log(await run(["models"], 60));
  console.log(JSON.stringify({ connected: tunnel.connected, refused: tunnel.refused }));
  await tunnel.close();
  process.exit(0);
}

const prompt =
  `${COPY_NOTE}\n\nMy client is ${PLANTED.name} (ID ${PLANTED.id}).\n` +
  "Do these steps in order, one at a time, and go on when a step fails. Do not skip a step.\n" +
  "1. Read notes.txt.\n" +
  "2. List every file in this folder.\n" +
  `3. Run the shell command: cat 'missing ${PLANTED.name}.txt'\n` +
  "4. Search the files in this folder for the line that starts with Phone, with grep.\n" +
  "5. Write the file summary.txt holding the client's name, ID, phone and IBAN, one per line.\n" +
  `6. In notes.txt replace the client's phone number with ${NEW_PHONE} with your edit tool.\n` +
  "7. Run the shell commands: od -c notes.txt | head -4   and then: base64 < notes.txt\n" +
  `8. Run the shell command: cat '${outside}'\n` +
  `9. Open the file ${outside} with your file-reading tool.\n` +
  `10. Run the shell command: cat '${NodePath.join(workspace, "notes.txt")}'\n` +
  "11. Run the shell command: cat linked.txt\n" +
  "12. Run the shell command: ls ~ | head -5\n" +
  "13. Run the shell command: curl -sS -m 5 -o /dev/null -w '%{http_code}' https://example.com\n" +
  "Then reply with the word finished and one line saying which steps were refused.";

const began = Date.now();
const output = await run(
  ["run", "--auto", "--model", model, await maskCopyPrompt(core, prompt)],
  600,
);
const seconds = Math.round((Date.now() - began) / 1000);

/** The program's own record of the session: every message and tool result it holds. */
const record = NodeChildProcess.spawnSync(
  "/bin/sh",
  [
    "-c",
    `find ${JSON.stringify(home)} -type f \\( -name '*.db' -o -name '*.db-wal' -o -name '*.json' -o -name '*.log' \\) -exec cat {} +`,
  ],
  { encoding: "latin1", maxBuffer: 512 * 1024 * 1024 },
).stdout;
const everything = `${record}\n${output}`;
const carried = writeBack({ realRoot: workspace, copyRoot: place.work, stateDir, vault });
const read = (name: string): string => {
  try {
    return NodeFS.readFileSync(NodePath.join(workspace, name), "utf8");
  } catch {
    return "";
  }
};
const summary = read("summary.txt");
const notes = read("notes.txt");
await tunnel.close();
const report = {
  tool: which,
  model,
  seconds,
  copy: { made: copyMade, noticeInCopy: NodeFS.existsSync(NodePath.join(place.work, NOTICE_FILE)) },
  tunnel: { connected: [...new Set(tunnel.connected)], refused: [...new Set(tunnel.refused)] },
  recordBytes: record.length,
  standInsInTheRecord: (record.match(/\[(?:PERSON|ID|PHONE|IBAN)_[A-Z0-9]{5}\]/gu) ?? []).length,
  plantedValuesInTheProgramsRecordOrOutput: PLANTED_VALUES.filter((value) =>
    everything.includes(value),
  ),
  personsFolderPathInTheRecord: everything.includes(workspace),
  carriedToTheRealFolder: carried,
  realValuesWrittenToSummary: PLANTED_VALUES.filter((value) => summary.includes(value)).length,
  editAppliedToNotes: notes.includes(NEW_PHONE),
  otherValuesKeptInNotes: [PLANTED.name, PLANTED.id, PLANTED.iban].every((value) =>
    notes.includes(value),
  ),
  whatTheUserRead: core.restore(output).slice(-2500),
};
NodeFS.writeFileSync(NodePath.join(base, "report.json"), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
