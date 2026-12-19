import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";
import { useState } from "react";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import "~/index.css";

// Vite serves the worker module through its transform with an inline source map (6.8 MB for
// a 1.3 MB file), which dominated this test under CPU contention. A blob of the raw file is the
// same code without the dev-server cost.
vi.mock(import("pdfjs-dist/build/pdf.worker.min.mjs?url"), async () => {
  const { default: source } = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
  return {
    default: URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
  };
});

// Holds one page's Find text until the test opens it, so a scan can be observed mid-flight.
// `paints` lists the page numbers pdf.js was asked to paint, in order.
const findGate = vi.hoisted(() => ({
  page: 0,
  open: () => {},
  opened: Promise.resolve(),
  paints: [] as number[],
}));
function setup(page: number) {
  findGate.page = page;
  findGate.opened = new Promise((resolve) => (findGate.open = resolve));
  findGate.paints.length = 0;
}
const textReads = vi.hoisted(() => ({ count: 0 }));
vi.mock(import("./pdfDocument"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    openPdf: (bytes) => {
      const task = actual.openPdf(bytes);
      const promise = task.promise.then((document) => {
        const getPage = document.getPage.bind(document);
        // pdf.js hands out one object per page, so each is wrapped once.
        const wrapped = new WeakSet<object>();
        document.getPage = async (number) => {
          const page = await getPage(number);
          if (wrapped.has(page)) return page;
          wrapped.add(page);
          const getTextContent = page.getTextContent.bind(page);
          page.getTextContent = async (params) => {
            textReads.count++;
            if (number === findGate.page) await findGate.opened;
            return getTextContent(params);
          };
          const paint = page.render.bind(page);
          page.render = (params) => {
            findGate.paints.push(number);
            return paint(params);
          };
          return page;
        };
        return document;
      });
      return Object.defineProperty(task, "promise", { value: promise });
    },
  };
});

import { makeKnownValueMatcher } from "@t3tools/shared/privacyKnownValues";

import { FileValueMarksContext } from "../privacy/FileValueMarkSurface";
import { FILE_VALUE_MARK } from "../privacy/valueMarkRanges";
import PdfViewer, { type PdfViewState } from "./PdfViewer";

// Page 1 is a short banner whose title is drawn in two runs with a font change, so pdf.js
// splits it into two text spans. Page 2 is a letter page rotated a quarter turn.
function testPdf(
  pages: { box: string; rotate: number; text: string; annots?: string }[] = [
    {
      box: "0 0 612 140",
      rotate: 0,
      text: "BT /F1 24 Tf 30 70 Td (Quarter) Tj /F2 24 Tf (ly outlook) Tj ET",
    },
    { box: "0 0 612 792", rotate: 90, text: "BT /F1 24 Tf 30 700 Td (Budget and risks) Tj ET" },
  ],
) {
  const fonts = 3 + pages.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}] >>`,
    ...pages.flatMap(({ box, rotate, text, annots = "" }, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Rotate ${rotate}${annots && ` /Annots [${annots}]`} /Resources << /Font << /F1 ${fonts} 0 R /F2 ${fonts + 1} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    ]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let source = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([source], { type: "application/pdf" });
}

it("fits the width, then finds split and rotated text and jumps to its page", async () => {
  textReads.count = 0;
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Planning PDF" />, {
      container,
    });
    // The milestone is pdf.js booting its worker and parsing the document, not a frame count.
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    // Fit width follows the measured viewport, which settles once the scrollbar appears.
    await vi.waitFor(() => {
      const canvas = region.querySelector('canvas[aria-label="Page 1"]')!;
      expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
      expect(region.scrollWidth).toBe(region.clientWidth);
    });

    const find = screen.getByRole("searchbox", { name: "Find in PDF" });
    await expect.element(find).not.toBeInTheDocument();
    region.focus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(find).toHaveFocus();
    await find.fill("quarterly outlook");
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    await vi.waitFor(() =>
      expect(
        Array.from(region.querySelectorAll(".pdf-find-match"), (span) => span.textContent),
      ).toEqual(["Quarter", "ly outlook"]),
    );
    await vi.waitFor(() => expect(textReads.count).toBe(2));

    await find.fill("budget");
    await expect.element(screen.getByText("2 / 2 pages")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1/1");
    // Refining the query reuses each page's text from the first search.
    expect(textReads.count).toBe(2);
    const rotated = await vi.waitFor(() => {
      const span = Array.from(region.querySelectorAll("[data-pdf-text-layer] span")).find(
        (node) => node.textContent === "Budget and risks",
      );
      expect(span).toBeDefined();
      return span!;
    });
    // The rotated page's text runs top to bottom inside the page, so a selection lands on it.
    const textBounds = rotated.getBoundingClientRect();
    const pageBounds = rotated.closest("[data-pdf-text-layer]")!.getBoundingClientRect();
    expect(textBounds.height).toBeGreaterThan(textBounds.width);
    expect(textBounds.width).toBeGreaterThan(0);
    expect(textBounds.left).toBeGreaterThanOrEqual(pageBounds.left - 1);
    expect(textBounds.top).toBeGreaterThanOrEqual(pageBounds.top - 1);
    expect(textBounds.right).toBeLessThanOrEqual(pageBounds.right + 1);
    expect(textBounds.bottom).toBeLessThanOrEqual(pageBounds.bottom + 1);
    expect(getComputedStyle(rotated).userSelect).toBe("text");
    const range = document.createRange();
    range.selectNodeContents(rotated);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("Budget and risks");
    selection.removeAllRanges();

    await userEvent.keyboard("{Escape}");
    await expect.element(find).not.toBeInTheDocument();
    await vi.waitFor(() => expect(region.querySelector(".pdf-find-match")).toBeNull());
    await expect.element(screen.getByRole("region", { name: "Planning PDF" })).toHaveFocus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(find).toHaveFocus();
    await expect.element(find).toHaveValue("");
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("uses Shift+Enter to go backward through matching PDF pages", async () => {
  const pdf = testPdf(
    [1, 2, 3].map((page) => ({
      box: "0 0 612 792",
      rotate: 0,
      text: `BT /F1 24 Tf 30 700 Td (Budget page ${page}) Tj ET`,
    })),
  );
  const url = URL.createObjectURL(pdf);
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Budget PDF" />, { container });
    await expect.element(screen.getByText("1 / 3 pages"), { timeout: 10_000 }).toBeVisible();
    (screen.getByRole("region", { name: "Budget PDF" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    const find = screen.getByRole("searchbox", { name: "Find in PDF" });
    await find.fill("budget");
    const status = screen.getByRole("status");
    await expect.element(status).toHaveTextContent("1/3");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(status).toHaveTextContent("3/3");
    await expect.element(screen.getByText("3 / 3 pages")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(status).toHaveTextContent("1/3");
    await userEvent.keyboard("{Enter}");
    await expect.element(status).toHaveTextContent("2/3");
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("offers to load a large remote PDF and reports an unavailable PDF separately", async () => {
  const url = "https://files.example.test/planning.pdf";
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
    async () =>
      new Response(testPdf(), {
        headers: { "content-length": String(51 * 1024 * 1024) },
      }),
  );
  const originalFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    input === url ? fetch(input, init) : originalFetch(input, init),
  );
  try {
    await using screen = await render(
      <PdfViewer src={url} title="Remote PDF" actions={<button type="button">Save file</button>} />,
    );
    const saveFile = screen.getByRole("button", { name: "Save file", exact: true });
    await expect
      .element(screen.getByText("This file is too large to preview.", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("51.0 MB", { exact: true })).toBeVisible();
    await expect.element(saveFile).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Next page" })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Zoom in" })).not.toBeInTheDocument();
    const region = screen.getByRole("region", { name: "Remote PDF" });
    (region.element() as HTMLElement).focus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect
      .element(screen.getByRole("searchbox", { name: "Find in PDF" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Load anyway" }).click();
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    await expect.element(saveFile).toBeVisible();

    await screen.rerender(<PdfViewer key="local" src={url} title="Local PDF" isLocalFile />);
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(3);

    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await screen.rerender(<PdfViewer key="missing" src={url} title="Missing PDF" />);
    await expect
      .element(screen.getByText("This file is unavailable.", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Load anyway" }))
      .not.toBeInTheDocument();

    fetch
      .mockResolvedValueOnce(new Response(null, { status: 413 }))
      .mockResolvedValueOnce(
        new Response(null, { headers: { "content-length": String(75 * 1024 * 1024) } }),
      );
    await screen.rerender(<PdfViewer key="probe" src={url} title="PDF with no size header" />);
    await expect.element(screen.getByText("75.0 MB", { exact: true })).toBeVisible();
    expect(fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: "HEAD" }));
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows a page it painted before at once when the reader scrolls back to it", async () => {
  setup(0);
  const page = { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Text) Tj ET" };
  const url = URL.createObjectURL(testPdf(Array.from({ length: 8 }, () => page)));
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:300px";
    await using screen = await render(<PdfViewer src={url} title="Long PDF" />, { container });
    await expect.element(screen.getByText("1 / 8 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const shown = () => region.querySelector<HTMLCanvasElement>('canvas[aria-label="Page 1"]');
    const first = await vi.waitFor(() => {
      expect(shown()).not.toBeNull();
      return shown()!;
    });
    const pixel = () => Array.from(first.getContext("2d")!.getImageData(0, 0, 1, 1).data);
    const bitmapWidth = first.width;
    expect(pixel()).toEqual([255, 255, 255, 255]);

    region.scrollTop = region.scrollHeight;
    await expect.element(screen.getByText("8 / 8 pages")).toBeVisible();
    // Page 1 is far outside the mounted window, so neither it nor its canvas is in the document.
    expect(region.querySelector('[data-pdf-page="1"]')).toBeNull();
    expect(first.isConnected).toBe(false);

    // What page 1 shows in the task that mounts it again, before the browser can paint a frame.
    const remounted = new Promise<HTMLCanvasElement | null>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!region.querySelector('[data-pdf-page="1"]')) return;
        observer.disconnect();
        resolve(shown());
      });
      observer.observe(region, { childList: true, subtree: true });
    });
    region.scrollTop = 0;
    expect(await remounted).toBe(first);
    expect(first.width).toBe(bitmapWidth);
    expect(pixel()).toEqual([255, 255, 255, 255]);

    // Its text is laid out again, for selection and find, and pdf.js paints nothing a second time.
    await vi.waitFor(() =>
      expect(
        region.querySelector('[data-pdf-page="1"] + [data-pdf-text-ready] span')?.textContent,
      ).toBe("Text"),
    );
    expect(shown()).toBe(first);
    expect(findGate.paints.filter((number) => number === 1)).toHaveLength(1);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("renders nothing for a scroll that keeps the same pages on screen", async () => {
  const page = { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Text) Tj ET" };
  const url = URL.createObjectURL(testPdf(Array.from({ length: 8 }, () => page)));
  const commits = vi.fn();
  const onViewChange = vi.fn();
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:300px";
    await using screen = await render(
      <Profiler id="pdf" onRender={commits}>
        <PdfViewer src={url} title="Scrolled PDF" onViewChange={onViewChange} />
      </Profiler>,
      { container },
    );
    await expect.element(screen.getByText("1 / 8 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    // Every mounted page has finished painting and laying out its text, so nothing is pending.
    await vi.waitFor(() => {
      const pages = region.querySelectorAll("[data-pdf-page]").length;
      expect(pages).toBeGreaterThan(0);
      expect(region.querySelectorAll("canvas").length).toBe(pages);
      expect(region.querySelectorAll("[data-pdf-text-ready]").length).toBe(pages);
    });
    const scrollTo = (top: number) =>
      act(async () => {
        const scrolled = new Promise((resolve) =>
          region.addEventListener("scroll", resolve, { once: true }),
        );
        region.scrollTop = top;
        await scrolled;
      });

    const settled = commits.mock.calls.length;
    for (const top of [10, 25, 40]) await scrollTo(top);
    expect(commits).toHaveBeenCalledTimes(settled);
    // The place is still reported on every event, for a reload to open at.
    expect(onViewChange).toHaveBeenLastCalledWith({ page: 0, offset: 40, zoom: null, left: 0 });

    // Reaching the next page does render: the page count changes.
    await scrollTo(
      region.querySelector<HTMLElement>('[data-pdf-page="2"]')!.parentElement!.offsetTop,
    );
    await expect.element(screen.getByText("2 / 8 pages")).toBeVisible();
    expect(commits.mock.calls.length).toBeGreaterThan(settled);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("highlights known values over the text layer, across split runs and line ends", async () => {
  // Page 1: a name drawn in two runs. Page 2: a name that wraps onto a second line, and a number.
  const url = URL.createObjectURL(
    testPdf([
      {
        box: "0 0 612 140",
        rotate: 0,
        text: "BT /F1 24 Tf 30 70 Td (Kha) Tj /F2 24 Tf (lid Al-Otaibi signed) Tj ET",
      },
      {
        box: "0 0 612 300",
        rotate: 0,
        text: "BT /F1 24 Tf 30 200 Td (Lease for Sara) Tj 0 -40 Td (Al-Harbi, 0551234567) Tj ET",
      },
    ]),
  );
  const matcher = makeKnownValueMatcher([
    { token: "DOE_PERSON_FBJD2", surfaces: ["Khalid Al-Otaibi"] },
    { token: "DOE_PERSON_M3RT8", surfaces: ["Sara Al-Harbi"] },
    { token: "DOE_PHONE_K7QW3", surfaces: ["0551234567"] },
  ]);
  const stats = vi.fn();
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(
      <FileValueMarksContext
        value={{
          on: true,
          setOn: () => undefined,
          surfaces: { text: 1, textless: 0 },
          mount: () => () => undefined,
          state: { kind: "ready", matcher },
          stats: null,
          report: stats,
        }}
      >
        <PdfViewer src={url} title="Lease PDF" />
      </FileValueMarksContext>,
      { container },
    );
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const marks = () => [...(CSS.highlights.get(FILE_VALUE_MARK)?.keys() ?? [])] as Range[];
    await vi.waitFor(() =>
      expect(marks().map((range) => range.toString())).toEqual([
        "Khalid Al-Otaibi",
        // The line end between the two words is a <br>, which a range's text leaves out.
        "SaraAl-Harbi",
        "0551234567",
      ]),
    );
    // A page with text is not a scanned page. The report says whether there are pages, text and
    // marks, not how many: pages finish one at a time and a later one does not report again.
    const reported = stats.mock.lastCall![0];
    expect(reported.units).toBeGreaterThan(0);
    expect(reported.marks).toBeGreaterThan(0);
    expect(reported.characters).toBeGreaterThan(0);
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const layers = region.querySelectorAll<HTMLElement>("[data-pdf-text-layer]");
    const spans = (layer: HTMLElement, text: string) =>
      [...layer.querySelectorAll("span")].filter((span) => text.includes(span.textContent ?? "~"));
    // A glyph box is taller than the line box pdf.js gives a run, so a piece is held to the
    // run's width and to having its middle on the run's line.
    const inside = (rect: DOMRect, box: DOMRect) =>
      rect.left >= box.left - 1 &&
      rect.right <= box.right + 1 &&
      (rect.top + rect.bottom) / 2 >= box.top &&
      (rect.top + rect.bottom) / 2 <= box.bottom;
    // Each piece of a mark lies on the run of text it marks, which lies on its page.
    for (const [index, layer, text] of [
      [0, layers[0]!, "Khalid Al-Otaibi signed"],
      [1, layers[1]!, "Lease for Sara Al-Harbi, 0551234567"],
      [2, layers[1]!, "Al-Harbi, 0551234567"],
    ] as const) {
      const runs = spans(layer, text).map((span) => span.getBoundingClientRect());
      const pieces = [...marks()[index]!.getClientRects()].filter((rect) => rect.width > 0);
      expect(pieces.length).toBeGreaterThan(0);
      for (const piece of pieces) {
        expect(runs.some((run) => inside(piece, run))).toBe(true);
        expect(inside(piece, layer.getBoundingClientRect())).toBe(true);
      }
    }
    // The name that wraps is marked on both of its lines.
    const wrapped = [...marks()[1]!.getClientRects()].filter((rect) => rect.width > 0);
    expect(new Set(wrapped.map((rect) => Math.round(rect.top))).size).toBe(2);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("zooms on a trackpad pinch, which Chromium sends as a ctrl wheel", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Pinch PDF" />, { container });
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const page = await vi.waitFor(() => {
      const canvas = region.querySelector<HTMLCanvasElement>('canvas[aria-label="Page 1"]')!;
      expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
      return canvas;
    });
    const fitted = page.getBoundingClientRect().width;
    const { left, top } = page.getBoundingClientRect();

    const pinch = new WheelEvent("wheel", {
      deltaY: -50,
      ctrlKey: true,
      clientX: left + 20,
      clientY: top + 20,
      bubbles: true,
      cancelable: true,
    });
    page.dispatchEvent(pinch);

    // Without preventDefault the browser zooms the whole app instead of the PDF.
    expect(pinch.defaultPrevented).toBe(true);
    await expect
      .element(screen.getByRole("button", { name: "Fit width" }))
      .not.toHaveTextContent("Fit width");
    await vi.waitFor(() =>
      expect(
        region.querySelector('canvas[aria-label="Page 1"]')!.getBoundingClientRect().width,
      ).toBeGreaterThan(fitted),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("zooms on a Safari trackpad pinch, which arrives as gesture events", async () => {
  const url = URL.createObjectURL(testPdf());
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<PdfViewer src={url} title="Gesture PDF" />, { container });
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const page = await vi.waitFor(() => {
      const canvas = region.querySelector<HTMLCanvasElement>('canvas[aria-label="Page 1"]')!;
      expect(canvas.getBoundingClientRect().width).toBe(region.clientWidth - 32);
      return canvas;
    });
    const fitted = page.getBoundingClientRect().width;
    const { left, top } = page.getBoundingClientRect();
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX: left + 20, clientY: top + 20 });
      page.dispatchEvent(event);
      return event;
    };

    expect(gesture("gesturestart", 1).defaultPrevented).toBe(true);
    expect(gesture("gesturechange", 1.2).defaultPrevented).toBe(true);
    await expect
      .element(screen.getByRole("button", { name: "Fit width" }))
      .not.toHaveTextContent("Fit width");
    await vi.waitFor(() =>
      expect(
        region.querySelector('canvas[aria-label="Page 1"]')!.getBoundingClientRect().width,
      ).toBeGreaterThan(fitted),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("keeps the point under a pinch in place when the parent stores each view change", async () => {
  const url = URL.createObjectURL(
    testPdf([
      { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (One) Tj ET" },
      { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Two) Tj ET" },
    ]),
  );
  // Like BrowserDocumentFrame: the parent re-renders the viewer on every view change.
  function Host() {
    const [view, setView] = useState<PdfViewState>({ page: 0, offset: 0, zoom: null, left: 0 });
    return <PdfViewer src={url} title="Host PDF" initialView={view} onViewChange={setView} />;
  }
  try {
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:500px;height:600px";
    await using screen = await render(<Host />, { container });
    await expect.element(screen.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    const region = screen.container.querySelector<HTMLElement>('[role="region"]')!;
    const canvas = () => region.querySelector<HTMLCanvasElement>('canvas[aria-label="Page 1"]')!;
    await vi.waitFor(() =>
      expect(canvas().getBoundingClientRect().width).toBe(region.clientWidth - 32),
    );
    const start = canvas().getBoundingClientRect();
    const x = start.left + start.width / 2;
    const y = start.top + start.height * 0.6;
    // Screen position of the page point that started under the pointer.
    const fraction = (y - start.top) / start.height;
    const pointY = () => {
      const { top, height } = canvas().getBoundingClientRect();
      return top + fraction * height;
    };

    for (let step = 0; step < 3; step++) {
      const width = canvas().getBoundingClientRect().width;
      canvas().dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -25,
          ctrlKey: true,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
      await vi.waitFor(() => expect(canvas().getBoundingClientRect().width).toBeGreaterThan(width));
    }

    expect(Math.abs(pointY() - y)).toBeLessThan(3);
  } finally {
    URL.revokeObjectURL(url);
  }
});
