import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { describe, expect, it } from "vite-plus/test";

import { patternDetector } from "../detect.ts";
import { makeOcrProvider } from "../providers/ocrProviders.ts";
import { Pseudonymizer } from "../pseudonymizer.ts";
import { Vault } from "../vault.ts";
import { deidentifyFile, exportDeidentified, openPdf } from "./index.ts";

/**
 * Live-service PDF test bench against real DoeDesk Cloud and Azure DI endpoints (no OCR mocks).
 * Enable with `DOEDESK_LIVE_TESTS=1` (and optional `DOEDESK_LIVE_OCR_TOKEN` / `DOEDESK_LIVE_AZURE_DI_KEY`).
 */

const ENDPOINT = process.env.DOEDESK_LIVE_OCR_ENDPOINT?.trim() || "https://api.doedesk.com";

const REQUIRE_LIVE = process.env.DOEDESK_LIVE_TESTS === "1";

const readLocalCloudToken = (): string | undefined => {
  if (process.env.DOEDESK_LIVE_OCR_TOKEN?.trim()) return process.env.DOEDESK_LIVE_OCR_TOKEN.trim();
  if (!REQUIRE_LIVE) return undefined;
  try {
    const configPath = NodePath.join(
      NodeOS.homedir(),
      ".doedesk",
      "userdata",
      "privacy",
      "config.json",
    );
    const parsed = JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as {
      readonly token?: unknown;
    };
    return typeof parsed.token === "string" && parsed.token.trim() !== ""
      ? parsed.token.trim()
      : undefined;
  } catch {
    return undefined;
  }
};

const CLOUD_TOKEN = readLocalCloudToken();
const AZURE_DI_KEY = process.env.DOEDESK_LIVE_AZURE_DI_KEY?.trim() || undefined;

const buildTextPdf = async (
  pages: ReadonlyArray<{
    readonly lines: ReadonlyArray<string>;
    readonly width?: number;
    readonly height?: number;
    readonly rotate?: number;
  }>,
): Promise<Buffer> => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const spec of pages) {
    const page = doc.addPage([spec.width ?? 612, spec.height ?? 792]);
    if (spec.rotate !== undefined) page.setRotation(degrees(spec.rotate));
    spec.lines.forEach((text, idx) => {
      page.drawText(text, {
        x: 54,
        y: (spec.height ?? 792) - 80 - idx * 28,
        size: 16,
        font,
        color: rgb(0.05, 0.05, 0.05),
      });
    });
  }
  return Buffer.from(await doc.save());
};

/** Builds a multi-page PDF exceeding `targetBytes` by embedding high-entropy images behind text. */
const buildLargeBytesPdf = async (pageCount: number, bytesPerPage: number): Promise<Buffer> => {
  const sharp = (await import("sharp")).default;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  // High-entropy noise PNG does not compress well, producing a predictable multi-MB page stream.
  const side = Math.ceil(Math.sqrt(bytesPerPage / 3));
  const noise = Buffer.allocUnsafe(side * side * 3);
  let seed = 0x12345678;
  for (let i = 0; i < noise.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    noise[i] = (seed >>> 24) & 0xff;
  }
  const pngBytes = await sharp(noise, { raw: { width: side, height: side, channels: 3 } })
    .png({ compressionLevel: 0 })
    .toBuffer();

  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([612, 792]);
    // Re-embed per page so each page carries its own XObject stream (not deduplicated).
    const image = await doc.embedPng(pngBytes);
    page.drawImage(image, { x: 40, y: 40, width: 532, height: 420 });
    // White band at the top for crisp readable text.
    page.drawRectangle({ x: 30, y: 520, width: 552, height: 240, color: rgb(1, 1, 1) });
    page.drawText(`Oversized Document Page ${i + 1}`, {
      x: 54,
      y: 700,
      size: 18,
      font,
      color: rgb(0, 0, 0),
    });
    if (i === 0) {
      page.drawText("Primary Phone: +966551234567", {
        x: 54,
        y: 650,
        size: 16,
        font,
        color: rgb(0, 0, 0),
      });
    }
    if (i === pageCount - 1) {
      page.drawText("Closing IBAN: SA4420000001234567891234", {
        x: 54,
        y: 650,
        size: 16,
        font,
        color: rgb(0, 0, 0),
      });
    }
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
};

describe.skipIf(!REQUIRE_LIVE && CLOUD_TOKEN === undefined)(
  "Live PDF de-identification bench (DoeDesk Cloud async OCR)",
  () => {
    const makeCloudContext = () => {
      if (CLOUD_TOKEN === undefined) {
        throw new Error("DOEDESK_LIVE_OCR_TOKEN is required when DOEDESK_LIVE_TESTS=1");
      }
      const reader = makeOcrProvider({
        provider: "doedeskCloud",
        settings: { endpoint: ENDPOINT },
        secrets: { token: CLOUD_TOKEN },
      });
      const failures: Array<unknown> = [];
      return {
        failures,
        context: {
          pseudonymizer: new Pseudonymizer(new Vault(), patternDetector),
          reader: { readLayout: reader.readLayout!, supportsPdfLayout: reader.supportsPdfLayout },
          onOcrFailure: (event: unknown) => failures.push(event),
        },
      };
    };

    it(
      "reads mixed orientation, blank middle page, and exports a clean scrubbed PDF",
      { timeout: 120_000 },
      async () => {
        const bytes = await buildTextPdf([
          {
            lines: [
              "Service Agreement Reference 2026-001",
              "Contact Phone: +966551234567",
              "Billing Email: billing.client@example.org",
            ],
          },
          { lines: [] }, // Blank middle page
          {
            width: 792,
            height: 612, // Landscape
            lines: ["Settlement Account IBAN: SA4420000001234567891234"],
          },
          {
            rotate: 90,
            lines: ["Backup Contact: backup.notice@example.org"],
          },
        ]);
        const { context, failures } = makeCloudContext();
        const layer = await deidentifyFile({ path: "mixed-agreement.pdf", bytes }, context, {
          projectId: "live-bench",
        });
        expect(failures).toEqual([]);
        expect(layer.warnings).toEqual([]);
        expect(layer.items.filter((item) => item.origin === "unreadable")).toEqual([]);

        const found = layer.items.map((item) => [
          item.target.type === "region" ? item.target.page : -1,
          item.kind,
          item.preview,
        ]);
        expect(found).toEqual(
          expect.arrayContaining([
            [0, "PHONE", "+966551234567"],
            [0, "EMAIL", "billing.client@example.org"],
            [2, "IBAN", "SA4420000001234567891234"],
            [3, "EMAIL", "backup.notice@example.org"],
          ]),
        );

        const exported = await exportDeidentified(
          { path: "mixed-agreement.pdf", bytes },
          layer,
          context,
        );
        const reopened = await openPdf(exported.bytes, { scale: 1 });
        expect(reopened.pageCount).toBe(4);
        await reopened.close();
        expect(exported.bytes.toString("latin1")).not.toContain("SA4420000001234567891234");
      },
    );

    it(
      "chunks a 60-page PDF natively without page cap and without blocking concurrent operations",
      { timeout: 300_000 },
      async () => {
        const pageCount = 60;
        const specs = Array.from({ length: pageCount }, (_, index) => {
          const lines = [`Annual Report Page ${index + 1} of ${pageCount}`];
          if (index === 0) lines.push("Lead Contact: lead.page1@example.org");
          if (index === 15) lines.push("Chunk 2 Phone: +966501112233");
          if (index === 30) lines.push("Chunk 3 IBAN: SA4420000001234567891234");
          if (index === 45) lines.push("Chunk 4 Email: chunk4.user@example.org");
          if (index === 59) lines.push("Final Page Phone: +966559998877");
          return { lines };
        });
        const bytes = await buildTextPdf(specs);
        const { context, failures } = makeCloudContext();

        // Verify a concurrent file inspection finishes well before the 60-page PDF finishes,
        // proving large PDF processing does not block other operations.
        let notifyStarted!: () => void;
        const firstChunkStarted = new Promise<void>((resolve) => {
          notifyStarted = resolve;
        });
        const baseReadLayout = context.reader.readLayout;
        const trackedContext = {
          ...context,
          reader: {
            ...context.reader,
            readLayout: (chunkBytes: Buffer, mediaType: string) => {
              notifyStarted();
              return baseReadLayout(chunkBytes, mediaType);
            },
          },
        };
        let pdfDone = false;
        const pdfPromise = deidentifyFile({ path: "annual-60p.pdf", bytes }, trackedContext, {
          projectId: "live-bench",
        }).finally(() => {
          pdfDone = true;
        });

        await firstChunkStarted;
        const textLayer = await deidentifyFile(
          {
            path: "urgent-note.txt",
            bytes: Buffer.from("Reach urgent.ops@example.org immediately."),
          },
          context,
          { projectId: "live-bench" },
        );
        expect(pdfDone).toBe(false);
        expect(textLayer.items.some((item) => item.preview === "urgent.ops@example.org")).toBe(
          true,
        );

        const pdfLayer = await pdfPromise;

        expect(failures).toEqual([]);
        expect(pdfLayer.warnings).toEqual([]);
        expect(pdfLayer.items.filter((item) => item.origin === "unreadable")).toEqual([]);

        const found = pdfLayer.items.map((item) => [
          item.target.type === "region" ? item.target.page : -1,
          item.kind,
          item.preview,
        ]);
        expect(found).toEqual(
          expect.arrayContaining([
            [0, "EMAIL", "lead.page1@example.org"],
            [15, "PHONE", "+966501112233"],
            [30, "IBAN", "SA4420000001234567891234"],
            [45, "EMAIL", "chunk4.user@example.org"],
            [59, "PHONE", "+966559998877"],
          ]),
        );
      },
    );

    it(
      "splits an oversized >21 MB PDF adaptively by byte size and reads every page cleanly",
      { timeout: 240_000 },
      async () => {
        // 6 pages x ~4 MB uncompressed image data = ~24 MB total (> 20 MB server cap).
        const bytes = await buildLargeBytesPdf(6, 4_200_000);
        expect(bytes.length).toBeGreaterThan(21 * 1024 * 1024);

        const { context, failures } = makeCloudContext();
        const layer = await deidentifyFile({ path: "oversized-24mb.pdf", bytes }, context, {
          projectId: "live-bench",
        });
        expect(failures).toEqual([]);
        expect(layer.warnings).toEqual([]);
        expect(layer.items.filter((item) => item.origin === "unreadable")).toEqual([]);
        const found = layer.items.map((item) => [
          item.target.type === "region" ? item.target.page : -1,
          item.kind,
          item.preview,
        ]);
        expect(found).toEqual(
          expect.arrayContaining([
            [0, "PHONE", "+966551234567"],
            [5, "IBAN", "SA4420000001234567891234"],
          ]),
        );
      },
    );
  },
);

describe.skipIf(!REQUIRE_LIVE && AZURE_DI_KEY === undefined)(
  "Live PDF de-identification bench (self-hosted Azure DI proxy)",
  () => {
    it(
      "reads multi-page PDF via Azure Document Intelligence prebuilt-read proxy",
      { timeout: 120_000 },
      async () => {
        if (AZURE_DI_KEY === undefined) {
          throw new Error("DOEDESK_LIVE_AZURE_DI_KEY is required when DOEDESK_LIVE_TESTS=1");
        }
        const reader = makeOcrProvider({
          provider: "azureDocumentIntelligence",
          settings: { endpoint: ENDPOINT, model: "prebuilt-read" },
          secrets: { apiKey: AZURE_DI_KEY },
        });
        const bytes = await buildTextPdf([
          { lines: ["Azure DI Test Page 1", "Direct Phone: +966551234567"] },
          { lines: ["Azure DI Test Page 2", "IBAN: SA4420000001234567891234"] },
        ]);
        const failures: Array<unknown> = [];
        const layer = await deidentifyFile(
          { path: "azure-proxy.pdf", bytes },
          {
            pseudonymizer: new Pseudonymizer(new Vault(), patternDetector),
            reader: { readLayout: reader.readLayout!, supportsPdfLayout: reader.supportsPdfLayout },
            onOcrFailure: (event) => failures.push(event),
          },
          { projectId: "live-azure" },
        );
        expect(failures).toEqual([]);
        expect(layer.warnings).toEqual([]);
        expect(layer.items.filter((item) => item.origin === "unreadable")).toEqual([]);
        expect(
          layer.items.map((item) => [
            item.target.type === "region" ? item.target.page : -1,
            item.kind,
            item.preview,
          ]),
        ).toEqual(
          expect.arrayContaining([
            [0, "PHONE", "+966551234567"],
            [1, "IBAN", "SA4420000001234567891234"],
          ]),
        );
      },
    );
  },
);
