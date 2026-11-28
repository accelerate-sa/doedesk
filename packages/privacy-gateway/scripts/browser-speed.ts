/**
 * Times de-identifying real browser snapshots with a real detection service: each string checked
 * whole (as `MaskingCore.maskNew` does) against `src/browser.ts` (pieces, each checked once).
 * usage: browser-speed.ts --snapshots <dir of .json, in the order taken> --presidio <address>
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { makeBrowserDeidentifier } from "../src/browser.ts";
import {
  cacheDetector,
  combineDetectors,
  type Detector,
  ignoreAppAuthoredBlocks,
  patternDetector,
} from "../src/detect.ts";
import { makeDetectProvider } from "../src/providers/index.ts";
import { Pseudonymizer } from "../src/pseudonymizer.ts";
import { Vault } from "../src/vault.ts";

const { values: args } = NodeUtil.parseArgs({
  options: {
    snapshots: { type: "string" },
    presidio: { type: "string" },
    threshold: { type: "string", default: "0.5" },
    entities: { type: "string", default: "PERSON,EMAIL_ADDRESS,PHONE_NUMBER,LOCATION" },
  },
});
if (args.snapshots === undefined || args.presidio === undefined) {
  console.error("usage: browser-speed.ts --snapshots <dir> --presidio <address>");
  process.exit(2);
}

const files = NodeFS.readdirSync(args.snapshots)
  .filter((name) => name.endsWith(".json"))
  .toSorted();
const snapshots = files.map(
  (name) =>
    JSON.parse(NodeFS.readFileSync(NodePath.join(args.snapshots ?? "", name), "utf8")) as unknown,
);

/** A pseudonymizer as the app builds it, over a service that counts what it is sent. */
const build = () => {
  const sent = { calls: 0, texts: 0, characters: 0 };
  const service = makeDetectProvider({
    provider: "presidio",
    settings: {
      endpoint: args.presidio ?? "",
      language: "en",
      entities: (args.entities ?? "").split(","),
      scoreThreshold: Number(args.threshold),
    },
    secrets: {},
  });
  const counted: Detector = {
    detect: (texts) => {
      sent.calls += 1;
      sent.texts += texts.length;
      sent.characters += texts.reduce((sum, text) => sum + text.length, 0);
      return service.detect(texts);
    },
  };
  const pseudonymizer = new Pseudonymizer(
    new Vault(),
    cacheDetector(combineDetectors([patternDetector, ignoreAppAuthoredBlocks(counted)])),
  );
  return { sent, pseudonymizer };
};

const stringsOf = (value: unknown, found: Array<string> = []): Array<string> => {
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) for (const child of value) stringsOf(child, found);
  else if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) stringsOf(child, found);
  }
  return found;
};

const rows: Array<Record<string, string | number>> = [];
const whole = build();
const pieces = build();
const browser = makeBrowserDeidentifier({ pseudonymizer: pieces.pseudonymizer });
for (const [index, snapshot] of snapshots.entries()) {
  const before = { ...whole.sent };
  let started = performance.now();
  await whole.pseudonymizer.mask(
    stringsOf(snapshot).map((text) => ({ text, mode: "detect" as const })),
  );
  const wholeMs = performance.now() - started;
  const beforePieces = { ...pieces.sent };
  started = performance.now();
  await browser.result(snapshot, { mode: "redacted", what: "snapshot", site: "localhost" });
  const piecesMs = performance.now() - started;
  rows.push({
    step: files[index] ?? "",
    characters: stringsOf(snapshot).reduce((sum, text) => sum + text.length, 0),
    "whole ms": Math.round(wholeMs),
    "whole sent chars": whole.sent.characters - before.characters,
    "pieces ms": Math.round(piecesMs),
    "pieces sent chars": pieces.sent.characters - beforePieces.characters,
    "pieces texts": pieces.sent.texts - beforePieces.texts,
  });
}
console.table(rows);
const median = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
console.log(
  JSON.stringify({
    steps: rows.length,
    wholeMedianMs: median(rows.map((row) => Number(row["whole ms"]))),
    piecesMedianMs: median(rows.map((row) => Number(row["pieces ms"]))),
    wholeTotalMs: rows.reduce((sum, row) => sum + Number(row["whole ms"]), 0),
    piecesTotalMs: rows.reduce((sum, row) => sum + Number(row["pieces ms"]), 0),
    wholeSentCharacters: whole.sent.characters,
    piecesSentCharacters: pieces.sent.characters,
  }),
);
