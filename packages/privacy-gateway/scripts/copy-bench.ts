/**
 * Measures what making a de-identified copy of a folder costs, with no network: a stand-in
 * detection service answers after a fixed wait, as in `masking-bench.ts`. Made-up files only.
 * `node scripts/copy-bench.ts <empty folder> [--text 24] [--office 4] [--latency 120] [--kilobytes 2]`
 * `--kilobytes` is the size of each text file: `--text 3000 --kilobytes 100` is a 300 MB folder.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { folderBytes, syncCopy } from "../src/copy/copy.ts";
import { writeBack } from "../src/copy/writeBack.ts";
import { docxOf, paragraph } from "../src/deidentify/testkit.ts";
import { combineDetectors, type Detector, patternDetector } from "../src/detect.ts";
import { Pseudonymizer } from "../src/pseudonymizer.ts";
import { Vault } from "../src/vault.ts";

const argument = (name: string, fallback: number): number => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : Number(process.argv[index + 1] ?? fallback);
};
const root = NodePath.resolve(process.argv[2] ?? "");
if (process.argv[2] === undefined) {
  console.error("usage: copy-bench.ts <empty folder> [--text 24] [--office 4] [--latency 120]");
  process.exit(2);
}
const textFiles = argument("text", 24);
const officeFiles = argument("office", 4);
const latency = argument("latency", 120);
const kilobytes = argument("kilobytes", 2);

const FIRST = ["Marta", "Jan", "Ewa", "Piotr", "Anna", "Tomasz", "Zofia", "Adam"];
const LAST = ["Kowalczyk", "Nowak", "Wisniewska", "Lewandowski", "Zielinska", "Kaminski"];
const person = (index: number): string =>
  `${FIRST[index % FIRST.length]} ${LAST[(index * 7) % LAST.length]}`;
const PEOPLE = Array.from({ length: FIRST.length * LAST.length }, (_, index) => person(index));

const real = NodePath.join(root, "real");
NodeFS.rmSync(root, { recursive: true, force: true });
let bytes = 0;
const put = (path: string, content: string | Buffer): void => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(real, path)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(real, path), content);
  bytes += content.length;
};
const filler = "The parties agree to the terms set out in the schedule and its annexes. ";
for (let index = 0; index < textFiles; index += 1) {
  const who = person(index);
  put(
    `matters/${String(index % 50).padStart(2, "0")}/${who.replace(" ", "_")}_note_${index}.txt`,
    `Client: ${who}\nPhone: +48 601 ${String(100 + (index % 900))} ${String(100 + ((index * 3) % 900))}\n${filler.repeat(Math.max(1, Math.round((kilobytes * 1000) / filler.length)))}\n`,
  );
}
for (let index = 0; index < officeFiles; index += 1) {
  put(
    `letters/letter_${index}.docx`,
    await docxOf(paragraph(`Dear ${person(index)},`) + paragraph(filler.repeat(10))),
  );
}

let calls = 0;
let characters = 0;
/** Finds the made-up names, after the wait a detection service takes. */
const slow: Detector = {
  detect: async (texts) => {
    calls += 1;
    characters += texts.reduce((sum, text) => sum + text.length, 0);
    await new Promise((resolve) => setTimeout(resolve, latency));
    return texts.map((text) =>
      PEOPLE.flatMap((name) => {
        const spans = [];
        for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
          spans.push({ start: at, end: at + name.length, kind: "PERSON" as const });
        }
        return spans;
      }),
    );
  },
};
const vault = new Vault();
const options = {
  realRoot: real,
  copyRoot: NodePath.join(root, "copy"),
  stateDir: NodePath.join(root, "state"),
  mode: "masked" as const,
  context: { pseudonymizer: new Pseudonymizer(vault, combineDetectors([patternDetector, slow])) },
  selection: [""],
};
const timed = async <T>(run: () => Promise<T> | T): Promise<{ ms: number; value: T }> => {
  const from = performance.now();
  const value = await run();
  return { ms: Math.round(performance.now() - from), value };
};
const taken = (): { calls: number; characters: number } => {
  const now = { calls, characters };
  calls = 0;
  characters = 0;
  return now;
};

let progressReports = 0;
const first = await timed(() =>
  syncCopy({ ...options, onProgress: () => void (progressReports += 1) }),
);
const megabytesOf = (folder: string): number => Number((folderBytes(folder) / 1e6).toFixed(2));
const disk = { copy: megabytesOf(options.copyRoot), kept: megabytesOf(options.stateDir) };
const firstCost = taken();
const again = await timed(() => syncCopy(options));
const againCost = taken();
NodeFS.appendFileSync(
  NodePath.join(real, "matters/00", NodeFS.readdirSync(NodePath.join(real, "matters/00"))[0] ?? ""),
  "One more line.\n",
);
const afterEdit = await timed(() => syncCopy(options));
const afterEditCost = taken();
const back = await timed(() =>
  writeBack({ realRoot: real, copyRoot: options.copyRoot, stateDir: options.stateDir, vault }),
);

console.log(
  JSON.stringify(
    {
      files: textFiles + officeFiles,
      megabytes: Number((bytes / 1e6).toFixed(2)),
      detectionWaitMs: latency,
      firstCopy: {
        ms: first.ms,
        ...firstCost,
        mirrored: first.value.mirrored,
        withheld: first.value.withheld.length,
        progressReports,
      },
      // `kept` is the manifest and the Office files as handed over, which cost nothing where
      // the disk clones files.
      diskMegabytes: disk,
      syncWithNothingChanged: { ms: again.ms, ...againCost },
      syncAfterOneFileChanged: { ms: afterEdit.ms, ...afterEditCost },
      writeBackWithNothingToCarry: { ms: back.ms },
      manifestKilobytes: Math.round(
        NodeFS.statSync(NodePath.join(options.stateDir, "manifest.json")).size / 1000,
      ),
    },
    null,
    1,
  ),
);
NodeFS.rmSync(root, { recursive: true, force: true });
