// oxlint-disable effecttsgo/node-builtin-import -- These fixtures use native paths and files read by the document worker.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  EXTRA_PROTECTION,
  GENERAL_PROTECTION,
  type ChatFileAttachment,
  type DeidentifyFileRef,
  type DeidentifyItem,
} from "@t3tools/contracts";
import {
  type DeidentifyContext,
  patternDetector,
  Pseudonymizer,
  REDACTED_LABEL,
  Vault,
} from "@t3tools/privacy-gateway";
import { boardDeckPptx, longContractDocx, payrollXlsx } from "@t3tools/privacy-gateway/fixtures";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import sharp from "sharp";

import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Deidentification from "./DeidentificationService.ts";

/** Made-up values in the fixed formats the pattern detector finds without any service. */
const IBAN = "SA0380000000608010167519";
const EMAIL = "huda.alsubaie@example.com";
const LETTER = `Dear team,\nPlease pay to ${IBAN} and write to ${EMAIL}.\nThank you.\n`;
const SHEET = `Name,IBAN,Note\nHuda,${IBAN},first\nSara,${IBAN},second\n`;

const PROJECT = "project-1";

interface Fixture {
  readonly service: Deidentification.DeidentificationService["Service"];
  readonly root: string;
  readonly stateDir: string;
  readonly vault: Vault;
  readonly write: (path: string, content: string | Buffer) => void;
  readonly file: (path: string) => DeidentifyFileRef;
}

/** The service over a project folder and a state folder of its own, and a vault to look into. */
const withService = <A, E>(
  use: (fixture: Fixture) => Effect.Effect<A, E, Scope.Scope>,
  extra: Omit<DeidentifyContext, "pseudonymizer"> = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "deidentify-project-" });
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "deidentify-state-" });
    const vault = new Vault(NodePath.join(stateDir, "vault.json"));
    const context: DeidentifyContext = {
      pseudonymizer: new Pseudonymizer(vault, patternDetector),
      ...extra,
    };
    const sources = Layer.succeed(Deidentification.DeidentificationSources, {
      stateDir,
      attachmentsDir: NodePath.join(stateDir, "attachments"),
      context: Effect.succeed(context),
      projectRoot: (projectId) => Effect.succeed(projectId === PROJECT ? root : undefined),
      reveal: () => Effect.succeed(true),
    });
    const service = yield* Deidentification.DeidentificationService.pipe(
      Effect.provide(Deidentification.layerWithSources.pipe(Layer.provide(sources))),
    );
    return yield* use({
      service,
      root,
      stateDir,
      vault,
      write: (path, content) => {
        const target = NodePath.join(root, path);
        NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
        NodeFS.writeFileSync(target, content);
      },
      file: (path) => ({ kind: "workspace", projectId: PROJECT, path }),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const itemOf = (items: ReadonlyArray<DeidentifyItem>, value: string): DeidentifyItem => {
  const found = items.find((item) => item.preview === value);
  if (found === undefined) throw new Error(`No item was found for ${value}.`);
  return found;
};

const whitePng = (): Promise<Buffer> =>
  sharp({ create: { width: 200, height: 120, channels: 3, background: "#ffffff" } })
    .png()
    .toBuffer();

/** A reader that finds no words: whatever is on the picture is marks it could not read. */
const wordlessReader = {
  readLayout: async (bytes: Buffer) => {
    const { width, height } = await sharp(bytes).metadata();
    return {
      text: "",
      pages: 1,
      layout: {
        pages: [{ page: 1, width, height, unit: "pixel", angle: 0, words: [], lines: [] }],
        handwritten: [],
      },
    };
  },
};

/** A white page with a row of letter-sized grey strokes on it that no reader returned. */
const markedPng = (): Promise<Buffer> => {
  const [width, height] = [1000, 600];
  const data = Buffer.alloc(width * height * 3, 255);
  for (let mark = 0; mark < 9; mark += 1) {
    for (let y = 300; y < 318; y += 1) {
      for (let x = 80 + mark * 22; x < 92 + mark * 22; x += 4) {
        data.fill(128, (y * width + x) * 3, (y * width + x) * 3 + 3);
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
};

describe("DeidentificationService", () => {
  it.effect("finds what a text file holds and shows it without touching the vault", () =>
    withService(({ service, write, file, vault }) =>
      Effect.gen(function* () {
        write("letter.txt", LETTER);
        const entries = vault.size;
        const inspected = yield* service.inspect({ file: file("letter.txt") });

        assert.strictEqual(inspected.name, "letter.txt");
        assert.strictEqual(inspected.layer.reviewState, "unreviewed");
        assert.strictEqual(inspected.layer.defaultMode, "mask");
        assert.deepStrictEqual(inspected.preview, { type: "text", text: LETTER });
        const iban = itemOf(inspected.layer.items, IBAN);
        assert.strictEqual(iban.action, "mask");
        assert.deepStrictEqual(iban.target, {
          type: "text",
          start: LETTER.indexOf(IBAN),
          end: LETTER.indexOf(IBAN) + IBAN.length,
        });
        itemOf(inspected.layer.items, EMAIL);
        // Looking makes no stand-in: only a copy does.
        assert.strictEqual(vault.size, entries);
      }),
    ),
  );

  it.effect("names what a file holds for a device that does not show the file", () =>
    withService(({ service, write, file }) =>
      Effect.gen(function* () {
        write("letter.txt", LETTER);
        const found = yield* service.found({ file: file("letter.txt") });

        // The layer a phone reviews is the one the studio shows, with no drawing of the file.
        assert.deepStrictEqual(Object.keys(found).toSorted(), ["layer", "name"]);
        assert.strictEqual(found.name, "letter.txt");
        assert.strictEqual(itemOf(found.layer.items, IBAN).preview, IBAN);
        const inspected = yield* service.inspect({ file: file("letter.txt") });
        assert.deepStrictEqual(found.layer, inspected.layer);

        // What is decided from there is what the studio and the copy see.
        const reviewed = yield* service.updateLayer({
          file: file("letter.txt"),
          changes: [
            { type: "setItemAction", id: itemOf(found.layer.items, EMAIL).id, action: "keep" },
            { type: "setReviewState", state: "reviewed" },
          ],
        });
        const again = yield* service.found({ file: file("letter.txt") });
        assert.strictEqual(again.layer.reviewState, "reviewed");
        assert.strictEqual(itemOf(again.layer.items, EMAIL).action, "keep");
        assert.deepStrictEqual(again.layer, reviewed);
      }),
    ),
  );

  it.effect("refuses a path that leads out of the project's folder", () =>
    withService(({ service, write, file, root }) =>
      Effect.gen(function* () {
        const outside = NodePath.join(NodePath.dirname(root), `${NodePath.basename(root)}-x.txt`);
        NodeFS.writeFileSync(outside, LETTER);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => NodeFS.rmSync(outside, { force: true })),
        );
        write("inside.txt", LETTER);
        NodeFS.symlinkSync(outside, NodePath.join(root, "link.txt"));

        for (const path of [`../${NodePath.basename(outside)}`, outside, "link.txt"]) {
          const error = yield* Effect.flip(service.inspect({ file: file(path) }));
          assert.strictEqual(error.reason, "missing");
        }
        const error = yield* Effect.flip(
          service.inspect({ file: { kind: "workspace", projectId: "other", path: "inside.txt" } }),
        );
        assert.strictEqual(error.reason, "missing");
      }),
    ),
  );

  it.effect("changes a layer: mode, one item, a person's own span, a column and a box", () =>
    withService(({ service, write, file }) =>
      Effect.gen(function* () {
        write("letter.txt", LETTER);
        write("people.csv", SHEET);
        write("scan.png", yield* Effect.promise(whitePng));

        const letter = yield* service.inspect({ file: file("letter.txt") });
        const email = itemOf(letter.layer.items, EMAIL);
        const start = LETTER.indexOf("Thank you");
        const changed = yield* service.updateLayer({
          file: file("letter.txt"),
          changes: [
            { type: "setDefaultMode", mode: "redact" },
            { type: "setItemAction", id: email.id, action: "keep" },
            {
              type: "addItem",
              action: "mask",
              target: { type: "text", start, end: start + "Thank you".length },
            },
          ],
        });
        assert.strictEqual(changed.defaultMode, "redact");
        assert.strictEqual(itemOf(changed.items, IBAN).action, "redact");
        assert.strictEqual(itemOf(changed.items, EMAIL).action, "keep");
        const own = itemOf(changed.items, "Thank you");
        assert.strictEqual(own.source, "manual");
        assert.strictEqual(own.action, "mask");

        // What was found cannot be deleted, only kept; a person's own item can.
        const removed = yield* service.updateLayer({
          file: file("letter.txt"),
          changes: [
            { type: "removeItem", id: email.id },
            { type: "removeItem", id: own.id },
          ],
        });
        assert.deepStrictEqual(
          removed.items.map((item) => item.preview),
          [IBAN, EMAIL],
        );

        yield* service.inspect({ file: file("people.csv") });
        const column = yield* service.updateLayer({
          file: file("people.csv"),
          changes: [
            {
              type: "addItem",
              action: "redact",
              target: {
                type: "cells",
                sheet: "csv",
                scope: "column",
                startRow: 1,
                endRow: null,
                startColumn: 0,
                endColumn: 0,
              },
            },
          ],
        });
        const marked = column.items.find((item) => item.source === "manual");
        assert.strictEqual(marked?.action, "redact");
        assert.strictEqual(marked?.target.type, "cells");

        yield* service.inspect({ file: file("scan.png") });
        const polygon = [
          { x: 0.1, y: 0.1 },
          { x: 0.4, y: 0.1 },
          { x: 0.4, y: 0.5 },
          { x: 0.1, y: 0.5 },
        ];
        const boxed = yield* service.updateLayer({
          file: file("scan.png"),
          changes: [
            { type: "addItem", action: "redact", target: { type: "region", page: 0, polygon } },
          ],
        });
        const box = boxed.items.find((item) => item.source === "manual");
        assert.deepStrictEqual(box?.target, { type: "region", page: 0, polygon });
        const moved = yield* service.updateLayer({
          file: file("scan.png"),
          changes: [
            {
              type: "moveItem",
              id: box?.id ?? "",
              // A corner dragged off the page comes back to its edge.
              target: {
                type: "region",
                page: 0,
                polygon: polygon.map((p) => ({ ...p, x: p.x + 0.8 })),
              },
            },
          ],
        });
        const after = moved.items.find((item) => item.id === box?.id);
        assert.deepStrictEqual(
          after?.target.type === "region" ? after.target.polygon.map((p) => p.x) : [],
          [0.9, 1, 1, 0.9],
        );

        // A box does not fit a text file.
        const error = yield* Effect.flip(
          service.updateLayer({
            file: file("letter.txt"),
            changes: [
              { type: "addItem", action: "redact", target: { type: "region", page: 0, polygon } },
            ],
          }),
        );
        assert.strictEqual(error.reason, "invalid");
      }),
    ),
  );

  it.effect("marks a reviewed file stale once it is edited outside the app", () =>
    withService(({ service, write, file, root }) =>
      Effect.gen(function* () {
        write("letter.txt", LETTER);
        yield* service.inspect({ file: file("letter.txt") });
        const reviewed = yield* service.updateLayer({
          file: file("letter.txt"),
          changes: [{ type: "setReviewState", state: "reviewed" }],
        });
        assert.strictEqual(reviewed.reviewState, "reviewed");
        assert.strictEqual(yield* service.status(file("letter.txt")), "reviewed");

        const edited = `${LETTER}Also call +966 55 123 4567.\n`;
        write("letter.txt", edited);
        // A time of its own, in seconds, so the file's date differs whatever the clock reads.
        NodeFS.utimesSync(NodePath.join(root, "letter.txt"), 2_000_000_000, 2_000_000_000);

        assert.strictEqual(yield* service.status(file("letter.txt")), "stale");
        assert.isTrue(Option.isNone(yield* service.reviewedCopy(file("letter.txt"))));
        const listed = yield* service.workspace(PROJECT);
        assert.strictEqual(listed.files[0]?.status, "stale");

        const again = yield* service.inspect({ file: file("letter.txt") });
        assert.strictEqual(again.layer.reviewState, "stale");
        assert.deepStrictEqual(again.preview, { type: "text", text: edited });
        // What was found before is found again in the file as it is now.
        itemOf(again.layer.items, IBAN);

        const rescanned = yield* service.inspect({ file: file("letter.txt"), rescan: true });
        assert.strictEqual(rescanned.layer.reviewState, "unreviewed");
      }),
    ),
  );

  it.effect(
    "exports a scrubbed copy, leaves the file alone and files nothing for a redaction",
    () =>
      withService(({ service, write, file, root, vault }) =>
        Effect.gen(function* () {
          write("letter.txt", LETTER);
          yield* service.inspect({ file: file("letter.txt") });
          yield* service.updateLayer({
            file: file("letter.txt"),
            changes: [{ type: "setDefaultMode", mode: "redact" }],
          });
          const entries = vault.size;
          const redacted = yield* service.exportCopy(file("letter.txt"));
          const text = redacted.bytes.toString("utf8");

          assert.strictEqual(redacted.fileName, "letter.deidentified.txt");
          assert.strictEqual(redacted.mediaType, "text/plain");
          assert.notInclude(text, IBAN);
          assert.notInclude(text, EMAIL);
          assert.include(text, REDACTED_LABEL);
          assert.deepStrictEqual(redacted.counts, { mask: 0, redact: 2, keep: 0 });
          // A redacted value is in no vault: nothing can turn it back.
          assert.strictEqual(vault.size, entries);
          assert.isFalse(vault.has(IBAN));
          assert.strictEqual(
            NodeFS.readFileSync(NodePath.join(root, "letter.txt"), "utf8"),
            LETTER,
          );
          assert.deepStrictEqual(NodeFS.readdirSync(root), ["letter.txt"]);

          // A copy for a turn exists only once a person has reviewed the file.
          assert.isTrue(Option.isNone(yield* service.reviewedCopy(file("letter.txt"))));
          yield* service.updateLayer({
            file: file("letter.txt"),
            changes: [
              { type: "setDefaultMode", mode: "mask" },
              { type: "setReviewState", state: "reviewed" },
            ],
          });
          const copy = Option.getOrThrow(yield* service.reviewedCopy(file("letter.txt")));
          const masked = copy.bytes.toString("utf8");
          assert.notInclude(masked, IBAN);
          assert.notInclude(masked, REDACTED_LABEL);
          // A masked value has a stand-in the vault can turn back.
          assert.isTrue(vault.has(IBAN));
          assert.strictEqual(new Pseudonymizer(vault, patternDetector).unmask(masked), LETTER);
          assert.strictEqual(
            NodeFS.readFileSync(NodePath.join(root, "letter.txt"), "utf8"),
            LETTER,
          );
        }),
      ),
  );

  it.effect("draws a picture as it is and as the copy would show it", () =>
    withService(({ service, write, file, root, vault }) =>
      Effect.gen(function* () {
        const png = yield* Effect.promise(whitePng);
        write("scan.png", png);
        const inspected = yield* service.inspect({ file: file("scan.png") });
        assert.strictEqual(inspected.preview.type, "pages");
        if (inspected.preview.type !== "pages") return;
        assert.deepStrictEqual(
          inspected.preview.pages.map((page) => [page.index, page.width, page.height]),
          [[0, 200, 120]],
        );

        const place = { type: "page", page: 0 } as const;
        const original = yield* service.preview({
          file: file("scan.png"),
          place,
          view: "original",
        });
        const hidden = yield* service.preview({
          file: file("scan.png"),
          place,
          view: "deidentified",
        });
        assert.strictEqual(original.mediaType, "image/png");
        assert.deepStrictEqual([hidden.width, hidden.height], [200, 120]);
        // Nothing reads pictures here, so the whole of it is hidden until a person decides.
        assert.isFalse(original.bytes.equals(hidden.bytes));
        assert.strictEqual(vault.size, 0);
        assert.isTrue(NodeFS.readFileSync(NodePath.join(root, "scan.png")).equals(png));

        const error = yield* Effect.flip(
          service.preview({
            file: file("scan.png"),
            place: { type: "page", page: 3 },
            view: "original",
          }),
        );
        assert.strictEqual(error.reason, "invalid");
      }),
    ),
  );

  it.effect(
    "looks again at a reviewed Office file whose layer was made by an earlier reading",
    () =>
      withService(({ service, write, file, stateDir }) =>
        Effect.gen(function* () {
          write("decks/board.pptx", yield* Effect.promise(boardDeckPptx));
          yield* service.inspect({ file: file("decks/board.pptx") });
          yield* service.updateLayer({
            file: file("decks/board.pptx"),
            changes: [{ type: "setReviewState", state: "reviewed" }],
          });
          assert.isTrue(Option.isSome(yield* service.reviewedCopy(file("decks/board.pptx"))));
          // The layer as an earlier version of the app left it: no word of which reading made it,
          // and nothing from the parts that reading never opened.
          const layers = NodePath.join(stateDir, "privacy", "layers");
          const [stored] = NodeFS.readdirSync(layers);
          const path = NodePath.join(layers, stored ?? "");
          const { scan: _scan, ...before } = JSON.parse(NodeFS.readFileSync(path, "utf8")) as {
            scan?: number;
            items: ReadonlyArray<{ target: { part?: string } }>;
          };
          const old = {
            ...before,
            items: before.items.filter((item) => item.target.part?.includes("/slides/") === true),
          };
          NodeFS.writeFileSync(path, JSON.stringify(old));

          // It is not taken for reviewed, no copy is made from it, and opening it searches again.
          assert.strictEqual(yield* service.status(file("decks/board.pptx")), "stale");
          assert.isTrue(Option.isNone(yield* service.reviewedCopy(file("decks/board.pptx"))));
          const again = yield* service.inspect({ file: file("decks/board.pptx") });
          assert.strictEqual(again.layer.reviewState, "stale");
          assert.isTrue(
            again.layer.items.some(
              (item) => item.target.type === "xml" && item.target.part.includes("slideMasters"),
            ),
          );
          assert.strictEqual(yield* service.status(file("decks/board.pptx")), "stale");
        }),
      ),
  );

  it.effect(
    "sends how an Office file is laid out: its outline at once, its pages as asked for",
    () =>
      withService(({ service, write, file }) =>
        Effect.gen(function* () {
          write("contracts/long.docx", yield* Effect.promise(() => longContractDocx(30)));
          write("decks/board.pptx", yield* Effect.promise(boardDeckPptx));
          write("payroll/march.xlsx", yield* Effect.promise(payrollXlsx));

          const contract = yield* service.inspect({ file: file("contracts/long.docx") });
          assert.strictEqual(contract.preview.type, "office");
          if (contract.preview.type !== "office") return;
          assert.strictEqual(contract.preview.outline?.type, "pages");
          if (contract.preview.outline?.type !== "pages") return;
          assert.strictEqual(contract.preview.outline.pages.length, 30);

          // However many pages are asked for, one answer carries a screen or two of them.
          const some = yield* service.officeLayout({
            file: file("contracts/long.docx"),
            want: { type: "pages", from: 10, count: 500 },
          });
          assert.strictEqual(some.content.type, "pages");
          if (some.content.type !== "pages") return;
          assert.deepStrictEqual(
            some.content.pages.map((page) => page.index),
            [10, 11, 12, 13, 14, 15, 16, 17],
          );
          const header = yield* service.officeLayout({
            file: file("contracts/long.docx"),
            want: { type: "part", part: "word/header1.xml" },
          });
          assert.strictEqual(header.content.type, "blocks");
          const missing = yield* service
            .officeLayout({
              file: file("contracts/long.docx"),
              want: { type: "part", part: "word/styles.xml" },
            })
            .pipe(Effect.flip);
          assert.strictEqual(missing.reason, "invalid");

          // Slides and their notes are numbered as they are shown, not by their parts' names.
          const deck = yield* service.inspect({ file: file("decks/board.pptx") });
          if (deck.preview.type !== "office") return assert.fail("a deck is an Office file");
          assert.strictEqual(deck.preview.outline?.type, "slides");
          assert.deepStrictEqual(
            deck.preview.parts
              .filter((part) => part.role === "notes")
              .map((part) => [part.name, part.number]),
            [
              ["ppt/notesSlides/notesSlide1.xml", 2],
              ["ppt/notesSlides/notesSlide2.xml", 4],
            ],
          );
          const slide = yield* service.officeLayout({
            file: file("decks/board.pptx"),
            want: { type: "part", part: "ppt/slides/slide2.xml" },
          });
          assert.strictEqual(slide.content.type, "slide");
          // What is not a slide goes by the slide that shows it, and says what it is: the
          // master on the first slide that draws its shapes, a chart and its workbook on theirs.
          const partOf = (name: string) => {
            const part = deck.preview.type === "office" ? deck.preview.parts : [];
            const found = part.find((entry) => entry.name === name);
            return found === undefined ? undefined : [found.role, found.number];
          };
          assert.deepStrictEqual(partOf("ppt/slideMasters/slideMaster1.xml"), ["master", 2]);
          assert.deepStrictEqual(partOf("ppt/charts/chart1.xml"), ["chart", 4]);
          assert.deepStrictEqual(
            partOf("ppt/embeddings/Microsoft_Excel_Sheet1.xlsx!xl/sharedStrings.xml"),
            ["workbook", 4],
          );
          assert.deepStrictEqual(partOf("docProps/core.xml"), ["properties", 1]);
          const chartSlide = yield* service.officeLayout({
            file: file("decks/board.pptx"),
            want: { type: "part", part: "ppt/slides/slide4.xml" },
          });
          if (chartSlide.content.type !== "slide") return assert.fail("a slide was asked for");
          assert.strictEqual(
            chartSlide.content.slide.shapes.find((shape) => shape.chart !== undefined)?.chart?.kind,
            "bar",
          );
          // A person's own mark on a chart's words is kept by the words it covers.
          const chartPart = deck.preview.parts.find(
            (part) => part.name === "ppt/charts/chart1.xml",
          );
          const at = chartPart?.text.indexOf("Jubail port") ?? -1;
          const marked = yield* service.updateLayer({
            file: file("decks/board.pptx"),
            changes: [
              {
                type: "addItem",
                action: "redact",
                target: { type: "xml", part: "ppt/charts/chart1.xml", start: at, end: at + 11 },
              },
            ],
          });
          assert.strictEqual(
            marked.items.find((item) => item.source === "manual")?.preview,
            "Jubail port",
          );

          // A workbook's cells come with how they look; what they hold is as it was.
          const workbook = yield* service.inspect({ file: file("payroll/march.xlsx") });
          if (workbook.preview.type !== "sheets") return assert.fail("a workbook has sheets");
          const [march, arabic] = workbook.preview.sheets;
          assert.strictEqual(march?.look?.rtl, false);
          assert.strictEqual(arabic?.look?.rtl, true);
          assert.deepStrictEqual(march?.look?.merges[0], {
            row: 0,
            column: 0,
            rows: 1,
            columns: 5,
          });
          assert.deepStrictEqual(march?.rows[2]?.cells.slice(2, 4), ["46082", "38500"]);
          assert.deepStrictEqual(march?.rows[2]?.shown?.slice(2, 4), [
            "1 Mar 2026",
            "SAR 38,500.00",
          ]);
          // The chart drawn on a sheet comes with the sheet, and what the workbook holds beside
          // its cells comes as text: each chart's part numbered by the sheet that shows it.
          assert.deepStrictEqual(
            march?.charts?.map((chart) => [chart.part, chart.kind]),
            [["xl/charts/chart1.xml", "bar"]],
          );
          assert.strictEqual(arabic?.charts, undefined);
          const beside = workbook.preview.parts ?? [];
          assert.deepStrictEqual(
            beside.flatMap((part) => (part.role === "chart" ? [[part.name, part.number]] : [])),
            [["xl/charts/chart1.xml", 1]],
          );
          assert.isTrue(beside.some((part) => part.role === "comments"));
          // A mark on words beside the cells is taken for a workbook as it is for a document.
          const comments = beside.find((part) => part.name === "xl/comments1.xml");
          const from = comments?.text.indexOf("before paying") ?? -1;
          const noted = yield* service.updateLayer({
            file: file("payroll/march.xlsx"),
            changes: [
              {
                type: "addItem",
                action: "mask",
                target: { type: "xml", part: "xl/comments1.xml", start: from, end: from + 13 },
              },
            ],
          });
          assert.strictEqual(
            noted.items.find((item) => item.source === "manual")?.preview,
            "before paying",
          );
        }),
      ),
  );

  it.effect("lists a folder's files, scans them in a batch and keeps the folder's policy", () =>
    withService(({ service, write }) =>
      Effect.gen(function* () {
        write("letter.txt", LETTER);
        write("data/people.csv", SHEET);
        write("notes.json", "{}");
        write("node_modules/pkg/readme.md", LETTER);
        write(".cache/old.txt", LETTER);

        const before = yield* service.workspace(PROJECT);
        assert.deepStrictEqual(
          before.files.map((entry) => [entry.path, entry.family, entry.status, entry.itemCount]),
          [
            ["data/people.csv", "csv", "notScanned", 0],
            ["letter.txt", "text", "notScanned", 0],
          ],
        );
        // A person is stopped once before new files are given, unless they say not to ask.
        assert.deepStrictEqual(before.policy, {
          defaultMode: "mask",
          requireReviewBeforeAi: false,
          alwaysReviewBeforeSend: true,
        });

        const policy = yield* service.policy({
          projectId: PROJECT,
          policy: { defaultMode: "redact", requireReviewBeforeAi: true },
        });
        assert.deepStrictEqual(policy, {
          defaultMode: "redact",
          requireReviewBeforeAi: true,
          alwaysReviewBeforeSend: true,
        });
        // "Do not ask" is kept as the person's own choice, not read as the default.
        const quiet = yield* service.policy({
          projectId: PROJECT,
          policy: { alwaysReviewBeforeSend: false },
        });
        assert.strictEqual(quiet.alwaysReviewBeforeSend, false);
        assert.strictEqual(
          (yield* service.policy({ projectId: PROJECT })).alwaysReviewBeforeSend,
          false,
        );
        // And the way back is the same setting.
        yield* service.policy({ projectId: PROJECT, policy: { alwaysReviewBeforeSend: true } });

        const one = yield* service.scanWorkspace({ projectId: PROJECT, paths: ["letter.txt"] });
        assert.deepStrictEqual(
          one.files.map((entry) => entry.status),
          ["notScanned", "unreviewed"],
        );

        const all = yield* service.scanWorkspace({ projectId: PROJECT });
        assert.deepStrictEqual(
          all.files.map((entry) => [entry.path, entry.status, entry.itemCount, entry.defaultMode]),
          [
            // Both IBANs, and the names its header says the first column holds.
            ["data/people.csv", "unreviewed", 4, "redact"],
            ["letter.txt", "unreviewed", 2, "redact"],
          ],
        );
        assert.deepStrictEqual(all.policy, policy);
        assert.deepStrictEqual(yield* service.policy({ projectId: PROJECT }), policy);
      }),
    ),
  );

  it.effect("reviews bytes that were sent ahead of a message", () =>
    withService(({ service, stateDir }) =>
      Effect.gen(function* () {
        const stagedId = yield* service.stage("ID card.txt", Buffer.from(LETTER));
        const ref: DeidentifyFileRef = { kind: "staged", stagedId, name: "ID card.txt" };
        const inspected = yield* service.inspect({ file: ref });
        assert.strictEqual(inspected.name, "ID card.txt");
        assert.isFalse(inspected.canReveal);
        itemOf(inspected.layer.items, IBAN);
        assert.strictEqual((yield* service.exportCopy(ref)).fileName, "ID card.deidentified.txt");
        assert.isFalse(yield* service.reveal(ref));
        assert.deepStrictEqual(NodeFS.readdirSync(NodePath.join(stateDir, "privacy", "staged")), [
          stagedId,
        ]);

        const unsupported = yield* Effect.flip(service.stage("old.doc", Buffer.from("x")));
        assert.strictEqual(unsupported.reason, "unsupported");
        const missing = yield* Effect.flip(
          service.inspect({ file: { kind: "staged", stagedId: "../vault.json" } }),
        );
        assert.strictEqual(missing.reason, "missing");
      }),
    ),
  );

  it.effect(
    "does not carry an approval across a folder profile change or an unreadable policy",
    () =>
      withService(({ service, write, file, stateDir }) =>
        Effect.gen(function* () {
          const ref = file("letter.txt");
          const date = "2025-10-26";
          write("letter.txt", LETTER + "Filed " + date);
          const approve = () =>
            service.updateLayer({
              file: ref,
              changes: [{ type: "setReviewState", state: "reviewed" }],
            });
          const set = (protection: typeof GENERAL_PROTECTION) =>
            service.policy({ projectId: PROJECT, policy: { protection } });
          yield* approve();
          yield* set(GENERAL_PROTECTION);
          assert.strictEqual(yield* service.status(ref), "reviewed");
          yield* set(EXTRA_PROTECTION);
          assert.strictEqual(yield* service.status(ref), "stale");
          assert.strictEqual((yield* service.workspace(PROJECT)).files[0]?.status, "stale");
          assert.isTrue(Option.isNone(yield* service.reviewedCopy(ref)));
          const refreshed = yield* service.inspect({ file: ref });
          assert.strictEqual(refreshed.layer.reviewState, "stale");
          assert.strictEqual(itemOf(refreshed.layer.items, date).action, "mask");
          yield* approve();
          assert.isTrue(Option.isSome(yield* service.reviewedCopy(ref)));
          yield* set(GENERAL_PROTECTION);
          assert.strictEqual((yield* approve()).reviewState, "stale");
          assert.strictEqual((yield* approve()).reviewState, "reviewed");
          const path = NodePath.join(stateDir, "privacy", "deidentify-policies.json");
          for (const damaged of [
            null,
            { protection: { dates: "invalid" } },
            { requireReviewBeforeAi: "false" },
          ]) {
            NodeFS.writeFileSync(path, JSON.stringify({ [PROJECT]: damaged }));
            assert.strictEqual(
              (yield* Effect.exit(service.policy({ projectId: PROJECT })))._tag,
              "Failure",
            );
          }
        }),
      ),
  );

  it.effect("keeps the correct policy on a staged upload when reviewed again by id alone", () =>
    withService(({ service }) =>
      Effect.gen(function* () {
        yield* service.policy({
          projectId: PROJECT,
          policy: { protection: EXTRA_PROTECTION, defaultMode: "redact" },
        });
        const date = "2025-10-26";
        const stagedId = yield* service.stage("letter.txt", Buffer.from("Filed " + date));
        const ref = { kind: "staged" as const, stagedId, name: "letter.txt" };
        const viewed = yield* service.inspect({ file: { ...ref, projectId: PROJECT } });
        assert.strictEqual(itemOf(viewed.layer.items, date).action, "redact");
        yield* service.updateLayer({
          file: ref,
          changes: [{ type: "setReviewState", state: "reviewed" }],
        });
        const copy = Option.getOrThrow(yield* service.reviewedCopy(ref));
        assert.notInclude(copy.bytes.toString(), date);
        assert.include(copy.bytes.toString(), REDACTED_LABEL);
        yield* service.policy({ projectId: PROJECT, policy: { protection: GENERAL_PROTECTION } });
        assert.isTrue(Option.isNone(yield* service.reviewedCopy(ref)));
      }),
    ),
  );

  /** Uploads the letter, reviews it as redacted, and sends it: the claim a chat makes. */
  const claimReviewedLetter = ({ service, stateDir }: Pick<Fixture, "service" | "stateDir">) =>
    Effect.gen(function* () {
      const attachmentsDir = NodePath.join(stateDir, "attachments");
      NodeFS.mkdirSync(attachmentsDir, { recursive: true });
      const pendingId = createPendingAttachmentId("txt");
      const bytes = Buffer.from(LETTER, "utf8");
      const pending: ChatFileAttachment = {
        type: "file",
        id: ChatAttachmentId.make(pendingId),
        name: "letter.txt",
        mimeType: "text/plain",
        sizeBytes: bytes.byteLength,
      };
      const pendingPath = resolveAttachmentPath({ attachmentsDir, attachment: pending })!;
      NodeFS.writeFileSync(pendingPath, bytes);

      const ref: DeidentifyFileRef = {
        kind: "attachment",
        attachmentId: pendingId,
        name: "letter.txt",
      };
      yield* service.inspect({ file: ref });
      yield* service.updateLayer({
        file: ref,
        changes: [
          { type: "setDefaultMode", mode: "redact" },
          { type: "setReviewState", state: "reviewed" },
        ],
      });

      const claimEnv = Layer.mergeAll(
        ServerConfig.ServerConfig.layerTest(stateDir, { prefix: "deidentify-claim-" }),
        Layer.succeed(Deidentification.DeidentificationService, service),
        Layer.succeed(DocumentText.DocumentText, {
          ensure: () => Effect.undefined,
        }),
      ).pipe(Layer.provide(NodeServices.layer));
      // Point ServerConfig.attachmentsDir at the fixture's attachmentsDir.
      const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
        ...(yield* ServerConfig.ServerConfig.pipe(Effect.provide(claimEnv))),
        attachmentsDir,
      });
      const claimed = yield* AttachmentClaims.claimPendingAttachments({
        threadId: "thread-1",
        attachments: [pending],
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            configLayer,
            Layer.succeed(Deidentification.DeidentificationService, service),
            Layer.succeed(DocumentText.DocumentText, { ensure: () => Effect.undefined }),
            NodeServices.layer,
          ),
        ),
      );

      assert.strictEqual(claimed.attachments.length, 1);
      const claimedAttachment = claimed.attachments[0]!;
      const finalPath = resolveAttachmentPath({
        attachmentsDir,
        attachment: claimedAttachment,
      })!;
      return { claimedAttachment, finalPath, pendingPath };
    });

  it.effect("claims a reviewed pending attachment using its de-identified copy on Send", () =>
    withService((fixture) =>
      Effect.gen(function* () {
        const { claimedAttachment, finalPath, pendingPath } = yield* claimReviewedLetter(fixture);
        const sentText = NodeFS.readFileSync(finalPath, "utf8");
        assert.notInclude(sentText, IBAN);
        assert.notInclude(sentText, EMAIL);
        assert.include(sentText, REDACTED_LABEL);
        assert.strictEqual(claimedAttachment.sizeBytes, Buffer.byteLength(sentText, "utf8"));
        // The pending upload stays untouched so retries/non-destructive layer invariants hold.
        assert.strictEqual(NodeFS.readFileSync(pendingPath, "utf8"), LETTER);
      }),
    ),
  );

  it.effect("reviews a sent attachment again from the upload it kept, not from what was sent", () =>
    withService((fixture) =>
      Effect.gen(function* () {
        const { service, stateDir } = fixture;
        const { claimedAttachment, finalPath } = yield* claimReviewedLetter(fixture);
        const sent = NodeFS.readFileSync(finalPath, "utf8");
        const ref: DeidentifyFileRef = {
          kind: "attachment",
          attachmentId: claimedAttachment.id,
          name: claimedAttachment.name,
        };

        // The file as it was uploaded, with the review made before it was sent.
        const inspected = yield* service.inspect({ file: ref });
        assert.deepStrictEqual(inspected.preview, { type: "text", text: LETTER });
        assert.strictEqual(inspected.layer.reviewState, "reviewed");
        assert.strictEqual(inspected.layer.defaultMode, "redact");
        assert.strictEqual(itemOf(inspected.layer.items, IBAN).action, "redact");

        // Kept where only this service reads, for this user alone.
        const originals = NodePath.join(stateDir, "privacy", "originals");
        const [kept] = NodeFS.readdirSync(originals);
        assert.strictEqual(kept, `${claimedAttachment.id}.txt`);
        if ((yield* HostProcess.Platform) !== "win32") {
          assert.strictEqual(NodeFS.statSync(originals).mode & 0o777, 0o700);
          assert.strictEqual(
            NodeFS.statSync(NodePath.join(originals, kept ?? "")).mode & 0o777,
            0o600,
          );
        }
        const stamp = (yield* service.decisions(PROJECT, [claimedAttachment.id]))(
          `:attached/${claimedAttachment.id}`,
        );
        assert.isTrue(stamp?.startsWith("reviewed:"));
        // An attachment the chat did not name has no stamp.
        assert.isUndefined(
          (yield* service.decisions(PROJECT))(`:attached/${claimedAttachment.id}`),
        );

        // The person keeps a value they had redacted: the next copy has it back.
        yield* service.updateLayer({
          file: ref,
          changes: [
            {
              type: "setItemAction",
              id: itemOf(inspected.layer.items, IBAN).id,
              action: "keep",
            },
          ],
        });
        const copy = Option.getOrThrow(yield* service.copyForChat(ref)).bytes.toString("utf8");
        assert.include(copy, IBAN);
        assert.notInclude(copy, EMAIL);
        const changed = (yield* service.decisions(PROJECT, [claimedAttachment.id]))(
          `:attached/${claimedAttachment.id}`,
        );
        assert.notStrictEqual(changed, stamp);
        // What the chat stores under the attachment's id is still the copy that was sent.
        assert.strictEqual(NodeFS.readFileSync(finalPath, "utf8"), sent);
        assert.notInclude(sent, IBAN);

        // Gone with the attachment: the review goes too, and only what was sent is left.
        yield* service.removeClaimedOriginal(claimedAttachment.id);
        assert.deepStrictEqual(NodeFS.readdirSync(originals), []);
        assert.isTrue(Option.isNone(yield* service.copyForChat(ref)));
        const after = yield* service.inspect({ file: ref });
        assert.deepStrictEqual(after.preview, { type: "text", text: sent });
      }),
    ),
  );

  it.effect(
    "covers a picture's unread marks for one file when asked, and uncovers them again",
    () =>
      withService(
        ({ service, write, file }) =>
          Effect.gen(function* () {
            write("marks.png", yield* Effect.promise(markedPng));
            const inks = (items: ReadonlyArray<DeidentifyItem>) =>
              items.filter((item) => item.origin === "ink");

            // Off unless asked: the marks are left as they are.
            const first = yield* service.inspect({ file: file("marks.png") });
            assert.strictEqual(first.layer.coverUnreadMarks, false);
            assert.deepStrictEqual(inks(first.layer.items), []);
            const polygon = [
              { x: 0.6, y: 0.1 },
              { x: 0.9, y: 0.1 },
              { x: 0.9, y: 0.3 },
              { x: 0.6, y: 0.3 },
            ];
            const boxed = yield* service.updateLayer({
              file: file("marks.png"),
              changes: [
                { type: "addItem", action: "redact", target: { type: "region", page: 0, polygon } },
              ],
            });
            const box = boxed.items.find((item) => item.source === "manual");
            assert.isDefined(box);

            const on = yield* service.updateLayer({
              file: file("marks.png"),
              changes: [{ type: "setCoverUnreadMarks", on: true }],
            });
            assert.strictEqual(on.coverUnreadMarks, true);
            assert.isAbove(inks(on.items).length, 0);
            assert.isTrue(inks(on.items).every((item) => item.action === "mask"));
            assert.deepStrictEqual(
              on.items.find((item) => item.id === box?.id),
              box,
            );
            // Kept for this file: opening it again does not change it back.
            const reopened = yield* service.inspect({ file: file("marks.png") });
            assert.strictEqual(reopened.layer.coverUnreadMarks, true);
            assert.deepStrictEqual(inks(reopened.layer.items), inks(on.items));

            // A person's own choice on one of them outlasts turning the setting off.
            const [chosen, ...rest] = inks(on.items);
            const decided = yield* service.updateLayer({
              file: file("marks.png"),
              changes: [{ type: "setItemAction", id: chosen?.id ?? "", action: "redact" }],
            });
            assert.strictEqual(
              decided.items.find((item) => item.id === chosen?.id)?.action,
              "redact",
            );

            const off = yield* service.updateLayer({
              file: file("marks.png"),
              changes: [{ type: "setCoverUnreadMarks", on: false }],
            });
            assert.strictEqual(off.coverUnreadMarks, false);
            assert.deepStrictEqual(
              inks(off.items).map((item) => [item.id, item.action]),
              [[chosen?.id, "redact"]],
            );
            for (const item of rest) {
              assert.isUndefined(off.items.find((other) => other.id === item.id));
            }
            assert.deepStrictEqual(
              off.items.find((item) => item.id === box?.id),
              box,
            );

            const again = yield* service.updateLayer({
              file: file("marks.png"),
              changes: [{ type: "setCoverUnreadMarks", on: true }],
            });
            assert.strictEqual(inks(again.items).length, inks(on.items).length);
            assert.strictEqual(
              again.items.find((item) => item.id === chosen?.id)?.action,
              "redact",
            );
          }),
        { reader: wordlessReader },
      ),
  );

  it.effect(
    "follows the global setting for a file nobody set, and leaves text files without it",
    () =>
      withService(
        ({ service, write, file }) =>
          Effect.gen(function* () {
            write("marks.png", yield* Effect.promise(markedPng));
            write("letter.txt", LETTER);
            const picture = yield* service.inspect({ file: file("marks.png") });
            assert.strictEqual(picture.layer.coverUnreadMarks, true);
            assert.isAbove(picture.layer.items.filter((item) => item.origin === "ink").length, 0);
            const letter = yield* service.inspect({ file: file("letter.txt") });
            assert.isUndefined(letter.layer.coverUnreadMarks);
          }),
        { reader: wordlessReader, policy: { coverUnreadInk: true } },
      ),
  );

  it.effect("brings a picture checked by an earlier reading up to date in the chats it is in", () =>
    withService(
      ({ service, write, file, stateDir }) =>
        Effect.gen(function* () {
          write("marks.png", yield* Effect.promise(markedPng));
          yield* service.inspect({ file: file("marks.png") });
          const fresh = (yield* service.decisions(PROJECT))("marks.png");

          // As an earlier version left it: read the first way, marks covered as they then were.
          const layers = NodePath.join(stateDir, "privacy", "layers");
          const [stored] = NodeFS.readdirSync(layers);
          const path = NodePath.join(layers, stored ?? "");
          const { scan: currentScan, ...before } = JSON.parse(
            NodeFS.readFileSync(path, "utf8"),
          ) as {
            scan?: number;
            items: ReadonlyArray<unknown>;
          };
          assert.isAtLeast(currentScan ?? 0, 3);
          assert.include(fresh, `:s${currentScan}`);
          const inkItem = {
            id: "auto-ink-old",
            source: "auto",
            origin: "ink",
            action: "mask",
            kind: "OTHER",
            label: "Marks that could not be read",
            target: {
              type: "region",
              page: 0,
              polygon: [
                { x: 0.08, y: 0.5 },
                { x: 0.3, y: 0.5 },
                { x: 0.3, y: 0.53 },
                { x: 0.08, y: 0.53 },
              ],
            },
          };
          NodeFS.writeFileSync(path, JSON.stringify({ ...before, items: [inkItem] }));

          // A chat that has the file sees a new decision and makes its copy again: no new chat.
          const old = (yield* service.decisions(PROJECT))("marks.png");
          assert.include(old, ":rescan");
          assert.notStrictEqual(old, fresh);
          assert.strictEqual(yield* service.status(file("marks.png")), "unreviewed");
          const again = yield* service.inspect({ file: file("marks.png") });
          assert.deepStrictEqual(
            again.layer.items.filter((item) => item.origin === "ink"),
            [],
          );
          const upgraded = (yield* service.decisions(PROJECT))("marks.png");
          assert.include(upgraded, `:s${currentScan}`);
          assert.notStrictEqual(upgraded, old);
          const { scan } = JSON.parse(NodeFS.readFileSync(path, "utf8")) as { scan?: number };
          assert.strictEqual(scan, currentScan);
        }),
      { reader: wordlessReader },
    ),
  );
});
