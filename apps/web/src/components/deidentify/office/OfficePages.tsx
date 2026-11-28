import type {
  DeidentifyOfficeNote,
  DeidentifyOfficeOutline,
  DeidentifyOfficePage,
} from "@t3tools/contracts";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { Spinner } from "~/components/ui/spinner";
import { observeResize } from "~/lib/observeResize";

import { OfficeBlocks } from "./OfficeBlocks";
import { type OfficeLayoutStore, useOfficePiece } from "./officeLayoutStore";
import { OfficePart, OfficeStyles } from "./OfficeMarks";
import { FULL_SCALE, PAGES_AT_ONCE, u } from "./officeStyle";

type PagesOutline = Extract<DeidentifyOfficeOutline, { type: "pages" }>;
type PageMeta = PagesOutline["pages"][number];

/** How wide the margin beside a page is where its comments are set, in CSS pixels. */
const COMMENTS_WIDTH = 184;
const GUTTER = 32;

const scaleVar = (scale: number): CSSProperties => ({ ["--u" as string]: `${scale}px` });

/* oxlint-disable react/no-array-index-key -- A laid-out page never changes: its notes keep their order. */
function Notes({ notes }: { readonly notes: ReadonlyArray<DeidentifyOfficeNote> }) {
  return notes.map((note, index) => (
    <div className="flex items-baseline" key={index} style={{ gap: u(3) }}>
      {note.mark === "" ? null : (
        <sup className="shrink-0 select-none" style={{ fontSize: u(6.5) }}>
          {note.mark}
        </sup>
      )}
      <div className="min-w-0 flex-1" data-part={note.part}>
        <OfficePart name={note.part}>
          <OfficeBlocks blocks={note.blocks} />
        </OfficePart>
      </div>
    </div>
  ));
}

/** A header or a footer: the same part on every page that names it, fetched once. */
function PageEdge({
  store,
  part,
}: {
  readonly store: OfficeLayoutStore;
  readonly part: string | null;
}) {
  const piece = useOfficePiece(store, part === null ? null : { type: "part", part });
  if (part === null || piece === null || piece === undefined) return null;
  if (piece.content.type !== "blocks") return null;
  return (
    <div data-part={part}>
      <OfficeStyles styles={piece.styles}>
        <OfficePart name={part}>
          <OfficeBlocks blocks={piece.content.blocks} />
        </OfficePart>
      </OfficeStyles>
    </div>
  );
}

function PageSheet({
  store,
  page,
  commented,
}: {
  readonly store: OfficeLayoutStore;
  readonly page: DeidentifyOfficePage;
  readonly commented: boolean;
}) {
  const { margin } = page;
  const comments = page.notes.filter((note) => note.kind === "comment");
  const footnotes = page.notes.filter((note) => note.kind !== "comment");
  return (
    <>
      <div
        className="flex shrink-0 flex-col bg-white text-black shadow-sm ring-1 ring-black/10"
        data-slot="deidentify-office-page"
        dir="ltr"
        style={{ width: u(page.width), minHeight: u(page.height) }}
      >
        <div
          className="shrink-0"
          data-office-region="header"
          style={{
            minHeight: u(margin.top),
            padding: `${u(margin.header)} ${u(margin.end)} 0 ${u(margin.start)}`,
          }}
        >
          <PageEdge part={page.header} store={store} />
        </div>
        <div
          className="flex min-h-0 flex-1 flex-col"
          style={{ padding: `0 ${u(margin.end)} 0 ${u(margin.start)}` }}
        >
          <div data-office-region="body" data-part={page.part}>
            <OfficePart name={page.part}>
              <OfficeBlocks blocks={page.blocks} />
            </OfficePart>
          </div>
          {footnotes.length === 0 ? null : (
            <div className="mt-auto" data-office-region="footnotes" style={{ paddingTop: u(10) }}>
              <div
                className="border-black border-t"
                style={{ width: u(144), marginBottom: u(4) }}
              />
              <Notes notes={footnotes} />
            </div>
          )}
        </div>
        <div
          className="flex shrink-0 flex-col justify-end"
          data-office-region="footer"
          style={{
            minHeight: u(margin.bottom),
            padding: `${u(8)} ${u(margin.end)} ${u(margin.footer)} ${u(margin.start)}`,
          }}
        >
          <PageEdge part={page.footer} store={store} />
        </div>
      </div>
      {!commented ? null : (
        <aside
          className="flex shrink-0 flex-col gap-2 text-black"
          data-office-region="comments"
          style={{ width: COMMENTS_WIDTH - 12, paddingTop: u(margin.top), ...scaleVar(1) }}
        >
          {comments.map((note, index) => (
            <div
              className="rounded-md border border-paper-mark bg-paper-note p-2 text-xs shadow-xs"
              key={index}
            >
              <Notes notes={[note]} />
            </div>
          ))}
        </aside>
      )}
    </>
  );
}

/** One page's place in the column. The page is drawn while it is near the screen, and only then. */
function PageSlot({
  store,
  meta,
  index,
  width,
  root,
  commented,
}: {
  readonly store: OfficeLayoutStore;
  readonly meta: PageMeta;
  readonly index: number;
  /** The width there is for a page's sheet, in CSS pixels. Zero until it has been measured. */
  readonly width: number;
  readonly root: RefObject<HTMLDivElement | null>;
  /** True when some page has comments: every page then keeps the margin they are set in. */
  readonly commented: boolean;
}) {
  const holder = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(index < 2);
  const [drawnHeight, setDrawnHeight] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches whether the page is near the scrolled view, so only those pages are drawn
  useEffect(() => {
    const element = holder.current;
    if (element === null) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry === undefined) return;
        // A page that scrolls away keeps the height it was drawn at, so the column does not jump.
        if (!entry.isIntersecting) setDrawnHeight(entry.boundingClientRect.height);
        setNear(entry.isIntersecting);
      },
      { root: root.current, rootMargin: "150% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  const scale = width === 0 ? FULL_SCALE : Math.min(FULL_SCALE, Math.max(0.2, width / meta.width));
  const from = Math.floor(index / PAGES_AT_ONCE) * PAGES_AT_ONCE;
  const piece = useOfficePiece(store, near ? { type: "pages", from, count: PAGES_AT_ONCE } : null);
  const page =
    piece !== null && piece !== undefined && piece.content.type === "pages"
      ? piece.content.pages.find((candidate) => candidate.index === index)
      : undefined;
  return (
    <div
      className="flex items-start justify-center gap-3"
      data-page={index}
      ref={holder}
      style={scaleVar(scale)}
    >
      {near && page !== undefined && piece !== null && piece !== undefined ? (
        <OfficeStyles styles={piece.styles}>
          <PageSheet commented={commented} page={page} store={store} />
        </OfficeStyles>
      ) : (
        <>
          <div
            className="flex shrink-0 items-center justify-center bg-white shadow-sm ring-1 ring-black/10"
            style={{ width: u(meta.width), height: drawnHeight ?? u(meta.height) }}
          >
            {near && piece === undefined ? <Spinner className="size-4" /> : null}
          </div>
          {commented ? <div className="shrink-0" style={{ width: COMMENTS_WIDTH - 12 }} /> : null}
        </>
      )}
    </div>
  );
}

/**
 * A Word document as a column of pages. Pages are fetched a few at a time as they come near the
 * screen and are taken down again when they leave, so a contract of two hundred pages costs
 * what two or three do.
 */
export function OfficePagesView({
  store,
  outline,
  revealPage,
  renderSurface,
  loose,
}: {
  readonly store: OfficeLayoutStore;
  readonly outline: PagesOutline;
  /** The page of the item chosen from the list, when it is not on the screen yet. */
  readonly revealPage: { readonly itemId: string; readonly page: number } | null;
  readonly renderSurface: (children: ReactNode) => ReactNode;
  readonly loose: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the room there is, so a page wider than it is drawn smaller
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    return observeResize(element, ([entry]) => {
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
  }, []);
  // Every page is drawn at one scale: room for comments beside one page is room beside all.
  const commented = outline.pages.some((page) =>
    page.places.some((place) => place.part.endsWith("comments.xml")),
  );
  const room = width === 0 ? 0 : Math.max(1, width - GUTTER - (commented ? COMMENTS_WIDTH : 0));
  const wantedItem = revealPage?.itemId ?? null;
  const wantedPage = revealPage?.page ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to the page of an item chosen from the list; the mark shows itself once its page is drawn
  useEffect(() => {
    const element = scroller.current;
    if (element === null || wantedItem === null || wantedPage === null) return;
    if (element.querySelector(`[data-item-id="${CSS.escape(wantedItem)}"]`) !== null) return;
    element.querySelector(`[data-page="${wantedPage}"]`)?.scrollIntoView({ block: "start" });
  }, [wantedItem, wantedPage]);
  return (
    <div
      className="min-h-0 min-w-0 flex-1 overflow-auto bg-muted/40 scrollbar-gutter-both"
      data-slot="deidentify-office-pages"
      ref={scroller}
    >
      {renderSurface(
        <div className="flex min-w-max flex-col gap-4 p-4">
          {outline.pages.map((meta, index) => (
            <PageSlot
              commented={commented}
              index={index}
              key={index}
              meta={meta}
              root={scroller}
              store={store}
              width={room}
            />
          ))}
        </div>,
      )}
      {loose === null ? null : <div className="flex flex-col p-4 pt-0">{loose}</div>}
    </div>
  );
}
