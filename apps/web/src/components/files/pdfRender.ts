import { pdfPageDistance } from "./pdfLayout";

/**
 * Painted pages that have scrolled out of the mounted window, so a page read once shows again at
 * once instead of white while pdf.js parses and paints it a second time. Oldest out first, and
 * held to a byte budget, so a long document costs no more memory than a short one.
 */
export function makePdfBitmapCache<
  Bitmap extends { readonly width: number; readonly height: number },
>(budgetBytes: number, release: (bitmap: Bitmap) => void) {
  // Insertion order is age: the first entry was parked longest ago.
  const parked = new Map<string, { owner: object; bitmap: Bitmap; bytes: number }>();
  const owners = new WeakMap<object, number>();
  const closed = new WeakSet<object>();
  let nextOwner = 0;
  let bytes = 0;
  const keyOf = (owner: object, page: number) => {
    let id = owners.get(owner);
    if (id === undefined) owners.set(owner, (id = nextOwner++));
    return `${id}:${page}`;
  };
  const take = (owner: object, page: number) => {
    const key = keyOf(owner, page);
    const entry = parked.get(key);
    if (!entry) return undefined;
    parked.delete(key);
    bytes -= entry.bytes;
    return entry.bitmap;
  };
  return {
    bytes: () => bytes,
    /** Removes the page's bitmap from the cache and hands it over: the caller owns it again. */
    take,
    park(owner: object, page: number, bitmap: Bitmap) {
      const replaced = take(owner, page);
      if (replaced) release(replaced);
      const size = bitmap.width * bitmap.height * 4;
      if (closed.has(owner) || size > budgetBytes) {
        release(bitmap);
        return;
      }
      parked.set(keyOf(owner, page), { owner, bitmap, bytes: size });
      bytes += size;
      for (const [key, entry] of parked) {
        if (bytes <= budgetBytes) break;
        parked.delete(key);
        bytes -= entry.bytes;
        release(entry.bitmap);
      }
    },
    /** Releases a closed document's pages, and any of them parked after this. */
    close(owner: object) {
      closed.add(owner);
      for (const [key, entry] of parked) {
        if (entry.owner !== owner) continue;
        parked.delete(key);
        bytes -= entry.bytes;
        release(entry.bitmap);
      }
    },
  };
}

/** Software canvases cost four bytes a pixel; about thirty pages at 150% display scaling. */
const PDF_BITMAP_BUDGET_BYTES = 256 * 1024 * 1024;

export const pdfBitmaps = makePdfBitmapCache<HTMLCanvasElement>(
  PDF_BITMAP_BUDGET_BYTES,
  (canvas) => {
    // A detached canvas keeps its pixels until it is collected; a zero size frees them now.
    canvas.width = 0;
    canvas.height = 0;
  },
);

/** What the reader is looking at, in the scroll container's pixels. */
export interface PdfRenderView {
  readonly offsets: readonly number[];
  readonly top: number;
  readonly height: number;
}

/**
 * Hands a page its turn to render. pdf.js paints on the main thread in 15 ms slices, one slice
 * per page per frame, so pages that all render at once hold every frame for the sum of them and
 * the page being read waits behind the ones around it.
 */
export type PdfRenderTurn = (
  /** For pdf.js's `onContinue`: called between slices, and resumes at once or when it may. */
  giveWay: (resume: () => void) => void,
) => Promise<unknown>;

/**
 * One page renders at a time, the nearest to the screen first. A page on screen does not wait
 * for one off screen: it starts at once, and the other stops at its next slice until no page on
 * screen is left to render.
 */
export function makePdfRenderQueue() {
  interface Job {
    readonly page: number;
    readonly run: PdfRenderTurn;
    resume: (() => void) | null;
  }
  let view: PdfRenderView = { offsets: [], top: 0, height: 0 };
  const waiting = new Set<Job>();
  const running = new Set<Job>();
  const distance = (job: Job) => pdfPageDistance(view.offsets, job.page, view.top, view.height);
  const nearest = () => {
    let best: Job | undefined;
    for (const job of waiting) if (!best || distance(job) < distance(best)) best = job;
    return best;
  };
  const overtakes = (job: Job, other: Job) => distance(job) === 0 && distance(other) > 0;
  const finish = (job: Job) => {
    waiting.delete(job);
    running.delete(job);
    advance();
  };
  const advance = () => {
    for (let job = nearest(); job; job = nearest()) {
      const next = job;
      for (const other of running) if (!overtakes(next, other)) return;
      waiting.delete(next);
      running.add(next);
      if (next.resume) {
        const { resume } = next;
        next.resume = null;
        resume();
        continue;
      }
      const giveWay = (resume: () => void) => {
        const yields =
          running.has(next) &&
          distance(next) > 0 &&
          (running.size > 1 || [...waiting].some((other) => overtakes(other, next)));
        if (!yields) {
          resume();
          return;
        }
        running.delete(next);
        next.resume = resume;
        waiting.add(next);
        advance();
      };
      void next.run(giveWay).then(
        () => finish(next),
        () => finish(next),
      );
    }
  };
  return {
    /** Tells the queue where the reader is. It reads this whenever it picks or yields. */
    look(next: PdfRenderView) {
      view = next;
    },
    /** Queues a page's turn. The returned function withdraws it, whether or not it has begun. */
    request(page: number, run: PdfRenderTurn) {
      const job: Job = { page, run, resume: null };
      waiting.add(job);
      advance();
      return () => finish(job);
    },
  };
}

const queues = new WeakMap<object, ReturnType<typeof makePdfRenderQueue>>();

/** The queue of one open document: its pages take turns with each other only. */
export function pdfRenderQueue(document: object) {
  let queue = queues.get(document);
  if (!queue) queues.set(document, (queue = makePdfRenderQueue()));
  return queue;
}
