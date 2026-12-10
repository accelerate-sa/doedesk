import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeWorkerThreads from "node:worker_threads";

import {
  type DecodedSymbol,
  type DetectedCode,
  symbolsToDetectedCodes,
} from "../redaction/barcodes.ts";
import type { Raster } from "../redaction/raster.ts";
import { libraryFolders, type PdfRenderOptions, UnreadablePdfError } from "./pdfPages.ts";

/**
 * Off-main-thread worker pool for PDF page rasterization (`pdfjs-dist` + `@napi-rs/canvas`)
 * and barcode/QR decoding (`zxing-wasm`). Uses `eval: true` with parent-resolved module paths
 * so it works identically from TypeScript source, bundled `bin.mjs`, Electron `.asar`, and SEA.
 */

const DEFAULT_SCALE = 300 / 72;
const DEFAULT_MAX_PAGE_PIXELS = 16_000_000;
const IDLE_TERMINATE_MS = 15_000;
const MAX_WORKERS = Math.min(2, Math.max(1, NodeOS.availableParallelism() - 1));

interface WorkerInitData {
  readonly pdfjsUrl: string;
  readonly pdfjsRoot: string;
  readonly zxingUrl: string;
  readonly zxingWasmPath: string;
  readonly folders: ReturnType<typeof libraryFolders>;
}

interface WorkerRenderReply {
  readonly id: number;
  readonly ok: true;
  readonly width: number;
  readonly height: number;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly rgb: Uint8Array;
  readonly symbols?: ReadonlyArray<DecodedSymbol> | undefined;
}

interface WorkerAckReply {
  readonly id: number;
  readonly ok: true;
}

interface WorkerErrorReply {
  readonly id: number;
  readonly ok: false;
  readonly message: string;
}

type WorkerReply = WorkerRenderReply | WorkerAckReply | WorkerErrorReply;

const WORKER_SCRIPT = `"use strict";
const fs = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");

let pdfjsPromise;
let zxingPromise;
const docs = new Map();

const loadPdfJs = () => {
  pdfjsPromise ??= import(workerData.pdfjsUrl);
  return pdfjsPromise;
};

const loadZxing = () => {
  zxingPromise ??= (async () => {
    const zxing = await import(workerData.zxingUrl);
    const wasm = fs.readFileSync(workerData.zxingWasmPath);
    zxing.prepareZXingModule({
      overrides: {
        wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length),
      },
    });
    return zxing;
  })();
  return zxingPromise;
};

parentPort.on("message", async (message) => {
  const { id, type } = message;
  try {
    if (type === "open") {
      const pdfjs = await loadPdfJs();
      const task = pdfjs.getDocument({
        data: new Uint8Array(message.bytes),
        ...workerData.folders,
        cMapPacked: true,
        useSystemFonts: false,
        enableXfa: false,
        verbosity: 0,
      });
      const document = await task.promise;
      docs.set(message.docId, {
        task,
        document,
        scale: message.scale,
        maxPagePixels: message.maxPagePixels,
      });
      parentPort.postMessage({ id, ok: true });
      return;
    }
    if (type === "close") {
      const entry = docs.get(message.docId);
      docs.delete(message.docId);
      if (entry !== undefined) await entry.task.destroy().catch(() => undefined);
      parentPort.postMessage({ id, ok: true });
      return;
    }
    if (type === "render") {
      const entry = docs.get(message.docId);
      if (entry === undefined) throw new Error("PDF document is not open in worker.");
      const page = await entry.document.getPage(message.pageIndex + 1);
      try {
        const size = page.getViewport({ scale: 1 });
        const fitted = Math.min(
          entry.scale,
          Math.sqrt(entry.maxPagePixels / (size.width * size.height)),
        );
        const viewport = page.getViewport({ scale: fitted });
        const width = Math.max(1, Math.ceil(viewport.width));
        const height = Math.max(1, Math.ceil(viewport.height));
        const factory = entry.document.canvasFactory;
        const target = factory.create(width, height);
        try {
          await page.render({
            canvas: target.canvas,
            canvasContext: target.context,
            viewport,
            background: "#ffffff",
          }).promise;
          const { data } = target.context.getImageData(0, 0, width, height);
          let symbols;
          if (message.scanCodes) {
            const zxing = await loadZxing();
            const raw = await zxing.readBarcodes(
              { data, width, height, colorSpace: "srgb" },
              { tryHarder: true, maxNumberOfSymbols: 32 },
            );
            symbols = raw.map((s) => ({
              text: s.text,
              format: s.format,
              isValid: s.isValid,
              position: {
                topLeft: { x: s.position.topLeft.x, y: s.position.topLeft.y },
                topRight: { x: s.position.topRight.x, y: s.position.topRight.y },
                bottomRight: { x: s.position.bottomRight.x, y: s.position.bottomRight.y },
                bottomLeft: { x: s.position.bottomLeft.x, y: s.position.bottomLeft.y },
              },
            }));
          }
          const pixels = width * height;
          const rgb = new Uint8Array(pixels * 3);
          for (let p = 0; p < pixels; p += 1) {
            rgb[p * 3] = data[p * 4];
            rgb[p * 3 + 1] = data[p * 4 + 1];
            rgb[p * 3 + 2] = data[p * 4 + 2];
          }
          parentPort.postMessage(
            {
              id,
              ok: true,
              width,
              height,
              widthPoints: size.width,
              heightPoints: size.height,
              rgb,
              symbols,
            },
            [rgb.buffer],
          );
        } finally {
          factory.destroy(target);
        }
      } finally {
        page.cleanup();
      }
      return;
    }
    throw new Error("Unknown PDF worker message: " + String(type));
  } catch (cause) {
    parentPort.postMessage({
      id,
      ok: false,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
});
`;

let resolvedInitData: WorkerInitData | null | undefined;

const getInitData = (): WorkerInitData | null => {
  if (resolvedInitData !== undefined) return resolvedInitData;
  try {
    const require = NodeModule.createRequire(import.meta.url);
    require.resolve("@napi-rs/canvas");
    const pdfjsPath = require.resolve("pdfjs-dist/legacy/build/pdf.mjs");
    const pdfjsRoot = NodePath.dirname(require.resolve("pdfjs-dist/package.json"));
    const zxingPath = require.resolve("zxing-wasm/reader");
    const zxingWasmPath = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
    resolvedInitData = {
      pdfjsUrl: NodeURL.pathToFileURL(pdfjsPath).href,
      pdfjsRoot,
      zxingUrl: NodeURL.pathToFileURL(zxingPath).href,
      zxingWasmPath,
      folders: libraryFolders(pdfjsRoot),
    };
  } catch {
    resolvedInitData = null;
  }
  return resolvedInitData;
};

interface PendingCall {
  readonly resolve: (reply: WorkerReply) => void;
  readonly reject: (error: Error) => void;
}

class PdfWorkerSlot {
  readonly worker: NodeWorkerThreads.Worker;
  inFlight = 0;
  dead = false;
  readonly #pending = new Map<number, PendingCall>();
  #nextId = 1;

  constructor(initData: WorkerInitData, onExit: () => void) {
    this.worker = new NodeWorkerThreads.Worker(WORKER_SCRIPT, {
      eval: true,
      workerData: initData,
    });
    // Never keep Node/CLI/tests alive when the worker is idle.
    this.worker.unref();
    this.worker.on("message", (reply: WorkerReply) => {
      const call = this.#pending.get(reply.id);
      if (call === undefined) return;
      this.#pending.delete(reply.id);
      this.inFlight = Math.max(0, this.inFlight - 1);
      call.resolve(reply);
    });
    const failAll = (error: Error) => {
      this.dead = true;
      for (const call of this.#pending.values()) call.reject(error);
      this.#pending.clear();
      this.inFlight = 0;
      onExit();
    };
    this.worker.on("error", (error) => failAll(error));
    this.worker.on("exit", (code) => {
      if (!this.dead) failAll(new Error(`PDF worker exited (${code}).`));
    });
  }

  request(payload: Record<string, unknown>): Promise<WorkerReply> {
    if (this.dead) return Promise.reject(new Error("PDF worker is closed."));
    const id = this.#nextId++;
    this.inFlight += 1;
    return new Promise<WorkerReply>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads Worker.postMessage takes no targetOrigin
      this.worker.postMessage({ ...payload, id });
    });
  }

  terminate(): void {
    this.dead = true;
    void this.worker.terminate();
  }
}

const pool: Array<PdfWorkerSlot> = [];
let activeJobs = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let nextDocId = 1;
let exitHookRegistered = false;

const terminateIdlePool = () => {
  if (idleTimer !== undefined) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  if (activeJobs > 0) return;
  while (pool.length > 0) pool.pop()?.terminate();
};

const scheduleIdleCleanup = () => {
  if (idleTimer !== undefined) clearTimeout(idleTimer);
  if (activeJobs > 0 || pool.length === 0) return;
  idleTimer = setTimeout(terminateIdlePool, IDLE_TERMINATE_MS);
  idleTimer.unref();
};

const ensureWorkers = (count: number): ReadonlyArray<PdfWorkerSlot> | null => {
  const initData = getInitData();
  if (initData === null) return null;
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.on("beforeExit", terminateIdlePool);
  }
  // Prune any dead slots first.
  for (let i = pool.length - 1; i >= 0; i -= 1) {
    if (pool[i]?.dead) pool.splice(i, 1);
  }
  const target = Math.min(MAX_WORKERS, Math.max(1, count));
  try {
    while (pool.length < target) {
      const slot = new PdfWorkerSlot(initData, () => {
        const idx = pool.indexOf(slot);
        if (idx !== -1) pool.splice(idx, 1);
      });
      pool.push(slot);
    }
    return pool.slice(0, target);
  } catch {
    return null;
  }
};

export interface WorkerRenderedPage {
  readonly index: number;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly raster: Raster;
  readonly codes?: ReadonlyArray<DetectedCode> | undefined;
}

export interface PdfWorkerSession {
  readonly concurrency: number;
  readonly renderPage: (
    pageIndex: number,
    options?: { readonly scanCodes?: boolean | undefined },
  ) => Promise<WorkerRenderedPage>;
  readonly close: () => Promise<void>;
}

/**
 * Opens a PDF document across the off-main-thread worker pool. Returns `null` when worker threads
 * are unavailable (caller falls back transparently to in-process `OpenedPdf`).
 */
export const openPdfWorkerSession = async (
  bytes: Buffer,
  pageCount: number,
  options: PdfRenderOptions = {},
): Promise<PdfWorkerSession | null> => {
  if (pageCount <= 1) return null;
  const desiredWorkers = Math.min(MAX_WORKERS, pageCount);
  const workers = ensureWorkers(desiredWorkers);
  if (workers === null || workers.length === 0) return null;

  if (idleTimer !== undefined) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  activeJobs += 1;
  const docId = nextDocId++;
  const scale = options.scale ?? DEFAULT_SCALE;
  const maxPagePixels = options.maxPagePixels ?? DEFAULT_MAX_PAGE_PIXELS;
  const opened: Array<PdfWorkerSlot> = [];

  try {
    await Promise.all(
      workers.map(async (slot) => {
        const reply = await slot.request({
          type: "open",
          docId,
          bytes: new Uint8Array(bytes),
          scale,
          maxPagePixels,
        });
        if (!reply.ok) throw new UnreadablePdfError(reply.message);
        opened.push(slot);
      }),
    );
  } catch {
    await Promise.all(
      opened.map((slot) => slot.request({ type: "close", docId }).catch(() => undefined)),
    );
    activeJobs = Math.max(0, activeJobs - 1);
    scheduleIdleCleanup();
    return null;
  }

  let closed = false;
  let roundRobin = 0;

  const pickWorker = (): PdfWorkerSlot => {
    let best = opened[roundRobin % opened.length] as PdfWorkerSlot;
    roundRobin += 1;
    for (const slot of opened) {
      if (!slot.dead && slot.inFlight < best.inFlight) best = slot;
    }
    return best;
  };

  return {
    concurrency: opened.length,
    renderPage: async (pageIndex, renderOptions) => {
      const slot = pickWorker();
      const scanCodes = renderOptions?.scanCodes === true;
      const reply = await slot.request({
        type: "render",
        docId,
        pageIndex,
        scanCodes,
      });
      if (!reply.ok) {
        throw new UnreadablePdfError(
          `Page ${pageIndex + 1} of the PDF could not be drawn: ${reply.message}`,
        );
      }
      const rendered = reply as WorkerRenderReply;
      const raster: Raster = {
        width: rendered.width,
        height: rendered.height,
        data: Buffer.from(rendered.rgb.buffer, rendered.rgb.byteOffset, rendered.rgb.byteLength),
      };
      const codes =
        scanCodes && rendered.symbols !== undefined
          ? symbolsToDetectedCodes(raster, rendered.symbols)
          : undefined;
      return {
        index: pageIndex,
        widthPoints: rendered.widthPoints,
        heightPoints: rendered.heightPoints,
        raster,
        codes,
      };
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await Promise.all(
        opened.map((slot) => slot.request({ type: "close", docId }).catch(() => undefined)),
      );
      activeJobs = Math.max(0, activeJobs - 1);
      scheduleIdleCleanup();
    },
  };
};
