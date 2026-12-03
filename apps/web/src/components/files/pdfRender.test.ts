import { describe, expect, it } from "vite-plus/test";
import { makePdfBitmapCache, makePdfRenderQueue } from "./pdfRender";

describe("makePdfBitmapCache", () => {
  // A 10 x 10 bitmap is 400 bytes.
  const bitmap = (name: string, side = 10) => ({ name, width: side, height: side });
  const setup = (budgetBytes: number) => {
    const released: string[] = [];
    const cache = makePdfBitmapCache<ReturnType<typeof bitmap>>(budgetBytes, (freed) =>
      released.push(freed.name),
    );
    return { cache, released };
  };

  it("hands a parked page back once, to whoever shows it again", () => {
    const { cache, released } = setup(1_000);
    const document = {};
    cache.park(document, 3, bitmap("page 4"));
    expect(cache.bytes()).toBe(400);
    expect(cache.take(document, 3)?.name).toBe("page 4");
    expect(cache.take(document, 3)).toBeUndefined();
    expect(cache.take({}, 3)).toBeUndefined();
    expect(cache.bytes()).toBe(0);
    expect(released).toEqual([]);
  });

  it("stays inside its budget by releasing the pages parked longest ago", () => {
    const { cache, released } = setup(1_000);
    const document = {};
    for (let page = 0; page < 2_000; page++) {
      cache.park(document, page, bitmap(`page ${page + 1}`));
      expect(cache.bytes()).toBeLessThanOrEqual(1_000);
    }
    expect(released).toHaveLength(1_998);
    expect(released.at(-1)).toBe("page 1998");
    expect(cache.take(document, 1_998)?.name).toBe("page 1999");
    expect(cache.take(document, 0)).toBeUndefined();
  });

  it("counts a page parked again as fresh, and releases the bitmap it replaces", () => {
    const { cache, released } = setup(800);
    const document = {};
    cache.park(document, 0, bitmap("page 1"));
    cache.park(document, 1, bitmap("page 2"));
    cache.park(document, 0, bitmap("page 1 again"));
    expect(released).toEqual(["page 1"]);
    cache.park(document, 2, bitmap("page 3"));
    expect(released).toEqual(["page 1", "page 2"]);
    expect(cache.take(document, 0)?.name).toBe("page 1 again");
  });

  it("never keeps a bitmap larger than the whole budget", () => {
    const { cache, released } = setup(1_000);
    cache.park({}, 0, bitmap("poster", 100));
    expect(released).toEqual(["poster"]);
    expect(cache.bytes()).toBe(0);
  });

  it("releases a closed document's pages and leaves another document's alone", () => {
    const { cache, released } = setup(10_000);
    const closed = {};
    const open = {};
    cache.park(closed, 0, bitmap("closed 1"));
    cache.park(open, 0, bitmap("open 1"));
    cache.park(closed, 1, bitmap("closed 2"));
    cache.close(closed);
    expect(released).toEqual(["closed 1", "closed 2"]);
    // A page of the closed document that unmounts afterwards is not kept either.
    cache.park(closed, 2, bitmap("closed 3"));
    expect(released).toEqual(["closed 1", "closed 2", "closed 3"]);
    expect(cache.bytes()).toBe(400);
    expect(cache.take(open, 0)?.name).toBe("open 1");
  });
});

describe("makePdfRenderQueue", () => {
  // Pages are 100 tall with a 16 gap, and the screen shows the first 100 pixels: page 1 only.
  const offsets = [16, 132, 248, 364, 480, 596];
  const setup = () => {
    const queue = makePdfRenderQueue();
    queue.look({ offsets, top: 0, height: 100 });
    const log: string[] = [];
    const request = (page: number) => {
      let finish = () => {};
      let giveWay: (resume: () => void) => void = () => {};
      const withdraw = queue.request(page, (yielding) => {
        log.push(`start ${page}`);
        giveWay = yielding;
        return new Promise<void>((resolve) => (finish = resolve));
      });
      return {
        finish: () => finish(),
        // What pdf.js does between two slices of a page's paint.
        slice: () => giveWay(() => log.push(`paint ${page}`)),
        withdraw,
      };
    };
    return { queue, log, request };
  };
  // A finished turn hands over in a microtask.
  const settled = () => Promise.resolve();

  it("renders one page at a time, the nearest to the screen first", async () => {
    const { log, request } = setup();
    const far = request(4);
    const near = request(2);
    const nearer = request(1);
    expect(log).toEqual(["start 4"]);
    far.finish();
    await settled();
    expect(log).toEqual(["start 4", "start 1"]);
    nearer.finish();
    await settled();
    expect(log).toEqual(["start 4", "start 1", "start 2"]);
    near.finish();
    await settled();
    expect(log).toHaveLength(3);
  });

  it("follows the reader: the order is decided when a turn comes up, not when it was asked for", async () => {
    const { queue, log, request } = setup();
    const first = request(0);
    request(1);
    request(4);
    queue.look({ offsets, top: 480, height: 100 });
    first.finish();
    await settled();
    expect(log).toEqual(["start 0", "start 4"]);
  });

  it("starts a page on screen at once and holds the page off screen at its next slice", async () => {
    const { log, request } = setup();
    const offscreen = request(3);
    offscreen.slice();
    expect(log).toEqual(["start 3", "paint 3"]);

    const onscreen = request(0);
    expect(log).toEqual(["start 3", "paint 3", "start 0"]);
    // The page off screen yields instead of painting its next slice.
    offscreen.slice();
    expect(log).toHaveLength(3);
    // The page on screen is never held.
    onscreen.slice();
    expect(log).toEqual(["start 3", "paint 3", "start 0", "paint 0"]);

    onscreen.finish();
    await settled();
    expect(log).toEqual(["start 3", "paint 3", "start 0", "paint 0", "paint 3"]);
  });

  it("gives a withdrawn page's turn to the next, and never resumes a withdrawn page", async () => {
    const { log, request } = setup();
    const offscreen = request(3);
    const onscreen = request(0);
    offscreen.slice();
    offscreen.withdraw();
    const next = request(2);
    expect(log).toEqual(["start 3", "start 0"]);
    onscreen.withdraw();
    expect(log).toEqual(["start 3", "start 0", "start 2"]);
    next.finish();
    await settled();
    expect(log).toHaveLength(3);
  });
});
