import type { FoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyItem,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyOfficeMedia,
  DeidentifyPagePreview,
  DeidentifyPoint,
  DeidentifyTarget,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { flushSync } from "react-dom";
import { MinusIcon, PlusIcon, QrCodeIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import {
  ActionControl,
  isDimmedMark,
  markName,
  useDeidentifyPicture,
  useStandInText,
} from "./DeidentifyControls";
import { REDACTED_SHOWN } from "./deidentifyLabels";
import {
  type Box,
  type BoxCorner,
  boxBetween,
  boxOfPolygon,
  isBoxLargeEnough,
  moveBox,
  polygonOfBox,
  resizeBox,
  sortBoxesForStacking,
} from "./deidentifyModel";

/** One page or picture the canvas shows, and how items and new boxes relate to it. */
export interface CanvasPicture {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly urls: { readonly original: string; readonly deidentified: string };
  /** Where an item is on this picture, or nothing when it is somewhere else. */
  readonly outlineOf: (item: DeidentifyItem) => ReadonlyArray<DeidentifyPoint> | undefined;
  readonly targetOf: (polygon: ReadonlyArray<DeidentifyPoint>) => DeidentifyTarget;
}

export const pagePicture = (page: DeidentifyPagePreview): CanvasPicture => ({
  key: `page:${page.index}`,
  width: page.width,
  height: page.height,
  urls: page.urls,
  outlineOf: (item) =>
    item.target.type === "region" && item.target.page === page.index
      ? item.target.polygon
      : undefined,
  targetOf: (polygon) => ({ type: "region", page: page.index, polygon }),
});

/** A picture inside a Word or PowerPoint file. Nothing for a drawing that cannot be opened. */
export const mediaPicture = (media: DeidentifyOfficeMedia): CanvasPicture | undefined =>
  media.size === null
    ? undefined
    : {
        key: `media:${media.part}`,
        width: media.size.width,
        height: media.size.height,
        urls: media.urls,
        outlineOf: (item) =>
          item.target.type === "media" && item.target.part === media.part
            ? item.target.polygon
            : undefined,
        targetOf: (polygon) => ({ type: "media", part: media.part, polygon }),
      };

type Drag =
  | {
      readonly kind: "draw";
      readonly pictureKey: string;
      readonly from: DeidentifyPoint;
      readonly to: DeidentifyPoint;
    }
  | {
      readonly kind: "move";
      readonly pictureKey: string;
      readonly id: string;
      readonly origin: Box;
      readonly from: DeidentifyPoint;
      readonly to: DeidentifyPoint;
    }
  | {
      readonly kind: "resize";
      readonly pictureKey: string;
      readonly id: string;
      readonly origin: Box;
      readonly corner: BoxCorner;
      readonly to: DeidentifyPoint;
    };

const ZOOM_STEPS: ReadonlyArray<number> = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const CORNERS: ReadonlyArray<BoxCorner> = ["nw", "ne", "sw", "se"];
const CORNER_CLASS: Readonly<Record<BoxCorner, string>> = {
  nw: "-top-1.5 -left-1.5 cursor-nwse-resize",
  ne: "-top-1.5 -right-1.5 cursor-nesw-resize",
  sw: "-bottom-1.5 -left-1.5 cursor-nesw-resize",
  se: "-right-1.5 -bottom-1.5 cursor-nwse-resize",
};

const percent = (value: number): string => `${value * 100}%`;

const placed = (box: Box) => ({
  left: percent(box.x),
  top: percent(box.y),
  width: percent(box.width),
  height: percent(box.height),
});

const boxTone = (action: DeidentifyAction): string =>
  action === "mask"
    ? "border-2 border-warning bg-warning/20"
    : action === "redact"
      ? "border border-black bg-black hover:bg-black/35"
      : "border border-dashed border-muted-foreground/70";

/** What a box over writing that could not be read says: the mark a redacted picture's legend explains. */
const UNREAD_MARK = "?";

function ItemBox({
  item,
  box,
  selected,
  dimmed,
  editable,
  onPointerDown,
  onCornerDown,
}: {
  readonly item: DeidentifyItem;
  readonly box: Box;
  readonly selected: boolean;
  readonly dimmed: boolean;
  readonly editable: boolean;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onCornerDown: (corner: BoxCorner, event: ReactPointerEvent<HTMLSpanElement>) => void;
}) {
  const m = useMessages();
  const standInText = useStandInText();
  const movable = editable && item.source === "manual";
  const name = markName(item, m);
  // A box over a word nobody could read is small: it shows a mark, not its name cut short.
  const unread =
    (item.origin === "unreadable" || item.origin === "ink") && item.replacement === undefined;
  const drawn = (
    <div
      aria-label={name}
      aria-pressed={selected}
      className={cn(
        "absolute rounded-xs data-[selected=true]:ring-2 data-[selected=true]:ring-ring data-[selected=true]:ring-inset",
        boxTone(item.action),
        movable ? "cursor-move" : "cursor-pointer",
        dimmed && "opacity-25",
      )}
      data-action={item.action}
      data-dimmed={dimmed ? "true" : undefined}
      data-covered={item.action === "redact" ? "" : undefined}
      data-item-id={item.id}
      data-selected={selected}
      data-source={item.source}
      onPointerDown={onPointerDown}
      role="button"
      style={placed(box)}
      tabIndex={-1}
    >
      {item.action === "keep" ? null : (
        <span
          className={cn(
            "pointer-events-none absolute start-0 top-0 flex max-w-full items-center gap-0.5 truncate rounded-br-xs px-1 font-mono text-3xs leading-4",
            item.action === "mask" ? "bg-warning text-black" : "text-white",
          )}
          data-slot="deidentify-box-badge"
          // In its own direction: Arabic is cut at its end, not at its first letters.
          dir="auto"
        >
          {item.origin === "code" ? <QrCodeIcon className="size-3 shrink-0" /> : null}
          {item.action === "mask" ? (unread ? UNREAD_MARK : standInText(item)) : m(REDACTED_SHOWN)}
        </span>
      )}
      {item.action === "keep" && item.origin === "code" ? (
        <QrCodeIcon className="pointer-events-none absolute start-0.5 top-0.5 size-3 text-muted-foreground" />
      ) : null}
      {movable && selected
        ? CORNERS.map((corner) => (
            <span
              className={cn(
                "absolute z-10 size-3 rounded-full border-2 border-ring bg-background",
                CORNER_CLASS[corner],
              )}
              data-corner={corner}
              key={corner}
              onPointerDown={(event) => onCornerDown(corner, event)}
            />
          ))
        : null}
    </div>
  );
  // The mark alone does not say what the box is: its name comes up over it.
  return unread ? <SharedTooltipTrigger label={name} render={drawn} /> : drawn;
}

function PageThumbnail({
  client,
  picture,
  fileRevision,
  number,
  count,
  current,
  onChoose,
}: {
  readonly client: DeidentifyClient;
  readonly picture: CanvasPicture;
  readonly fileRevision: string;
  readonly number: number;
  readonly count: number;
  readonly current: boolean;
  readonly onChoose: () => void;
}) {
  const gt = useGT();
  const element = useRef<HTMLButtonElement | null>(null);
  const [seen, setSeen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page of a long document is drawn only once its thumbnail scrolls into view
  useEffect(() => {
    const target = element.current;
    if (target === null || seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [seen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the page being read in sight in the strip as the document scrolls
  useEffect(() => {
    const target = element.current;
    const strip = target?.parentElement;
    if (!current || target === null || strip === null || strip === undefined) return;
    // The strip alone is scrolled: `scrollIntoView` would stop the pages' own smooth scrolling.
    const at = target.getBoundingClientRect();
    const seen = strip.getBoundingClientRect();
    if (at.top < seen.top) strip.scrollBy({ top: at.top - seen.top });
    else if (at.bottom > seen.bottom) strip.scrollBy({ top: at.bottom - seen.bottom });
  }, [current]);
  const { address } = useDeidentifyPicture(
    client,
    seen ? picture.urls.original : null,
    fileRevision,
  );
  return (
    <button
      aria-current={current ? "page" : undefined}
      aria-label={gt("Page {number}", { number })}
      className={cn(
        "relative w-full shrink-0 overflow-hidden rounded-md border bg-background outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        current ? "border-ring ring-1 ring-ring" : "border-border hover:border-foreground/30",
      )}
      onClick={onChoose}
      ref={element}
      style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
      type="button"
    >
      {address === null ? null : (
        <img alt="" className="size-full object-cover" draggable={false} src={address} />
      )}
      <span className="absolute start-1 bottom-1 rounded bg-background/85 px-1 text-3xs text-muted-foreground tabular-nums">
        {number}
      </span>
      {count > 0 ? (
        <span className="absolute end-1 top-1 rounded-full bg-warning px-1 text-3xs font-medium text-black tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}

/** How far beyond the part of the column on screen a page is fetched ahead of being reached. */
const NEAR_MARGIN = "1200px 0px";
/** What an arrow key scrolls the pages by, as a browser's own scrolling does. */
const LINE = 40;
/** The space above the first page: a page gone to stops below it. */
const COLUMN_PADDING = 16;

const isTyping = (target: Element): boolean =>
  (target instanceof HTMLElement && target.isContentEditable) ||
  target.closest("input, textarea, select") !== null;

type Scroll = { readonly by: ScrollToOptions } | { readonly to: ScrollToOptions };

/** Where a scrolling key takes the pages, or null for any other key. */
const scrollOf = (key: string, shift: boolean, viewport: HTMLElement): Scroll | null => {
  const screenful = viewport.clientHeight * 0.875;
  if (key === " ") return { by: { top: shift ? -screenful : screenful } };
  if (shift) return null;
  switch (key) {
    case "ArrowDown":
      return { by: { top: LINE } };
    case "ArrowUp":
      return { by: { top: -LINE } };
    case "ArrowRight":
      return { by: { left: LINE } };
    case "ArrowLeft":
      return { by: { left: -LINE } };
    case "PageDown":
      return { by: { top: screenful } };
    case "PageUp":
      return { by: { top: -screenful } };
    case "Home":
      return { to: { top: 0 } };
    case "End":
      return { to: { top: viewport.scrollHeight } };
    default:
      return null;
  }
};

/**
 * One page in the column. Its place is kept at its size from the start, so the column does not
 * jump; its picture is fetched once it comes near the part on screen.
 */
function CanvasPage({
  client,
  picture,
  index,
  label,
  view,
  revision,
  eager,
  viewport,
  pages,
  zoom,
  editable,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  children,
}: {
  readonly client: DeidentifyClient;
  readonly picture: CanvasPicture;
  readonly index: number;
  readonly label: string;
  readonly view: "original" | "deidentified";
  readonly revision: string;
  /** Fetched wherever it is: the page being read, or the one holding the chosen box. */
  readonly eager: boolean;
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly pages: Map<string, HTMLDivElement>;
  readonly zoom: number;
  readonly editable: boolean;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly children: ReactNode;
}) {
  const element = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page of a long document is fetched only while it is near the part of the column on screen
  useEffect(() => {
    const target = element.current;
    if (target === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last !== undefined) setNear(last.isIntersecting);
      },
      { root: viewport.current, rootMargin: NEAR_MARGIN },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [viewport]);
  const { address, loading } = useDeidentifyPicture(
    client,
    near || eager ? picture.urls[view] : null,
    revision,
  );
  return (
    <div
      aria-label={label}
      className={cn(
        "relative isolate mx-auto shrink-0 touch-none bg-white shadow-sm outline-none ring-1 ring-border select-none",
        editable && "cursor-crosshair",
      )}
      data-page-index={index}
      data-testid="deidentify-page"
      dir="ltr"
      onPointerCancel={onPointerCancel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      ref={(node) => {
        element.current = node;
        if (node === null) return;
        pages.set(picture.key, node);
        return () => {
          if (pages.get(picture.key) === node) pages.delete(picture.key);
        };
      }}
      role="group"
      style={{
        width: `calc(min(100%, 56rem) * ${zoom})`,
        aspectRatio: `${picture.width} / ${picture.height}`,
      }}
      tabIndex={-1}
    >
      {address === null ? null : (
        <img alt="" className="pointer-events-none size-full" draggable={false} src={address} />
      )}
      {children}
      {loading ? (
        <div className="pointer-events-none absolute end-2 top-2 rounded-full bg-background/80 p-1.5 shadow-sm">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every page or picture of a file, one under another, with everything marked on them. Dragging
 * on a page draws a box; a box a person drew can be moved and resized; choosing any box opens
 * what to do with it. The pages scroll with the keyboard as soon as they are open.
 */
export function VisualDeidentifyCanvas({
  client,
  pictures,
  current,
  onCurrent,
  layer,
  view,
  selectedId,
  activeCategory,
  onSelect,
  onChanges,
}: {
  readonly client: DeidentifyClient;
  readonly pictures: ReadonlyArray<CanvasPicture>;
  /** The one category the list shows: boxes of any other step back. Null shows all alike. */
  readonly activeCategory: FoundCategory | null;
  /** The page being read: the one the strip of pages marks. */
  readonly current: number;
  readonly onCurrent: (index: number) => void;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onChanges: (changes: ReadonlyArray<DeidentifyLayerChange>) => void;
}) {
  const gt = useGT();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [pages] = useState(() => new Map<string, HTMLDivElement>());
  // The page a scroll started from the strip is headed for: pages passed on the way are not
  // reported as the one being read.
  const heading = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const editable = view === "original";
  const revision = view === "original" ? layer.fileRevision : layer.revision;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the arrow and page keys scroll the pages as soon as they open, without a click first
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || !isTyping(active)) viewportRef.current?.focus({ preventScroll: true });
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);

  // Scroll keys pressed on the pages, a page or box on them, or the studio around them scroll
  // the pages, the same wherever the focus is among them and in every browser.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on the document before the dialog, which keeps its keys from reaching it
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const viewport = viewportRef.current;
      const { target } = event;
      if (viewport === null || event.defaultPrevented || !(target instanceof Element)) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      // Anything beside the pages, such as the list, keeps its keys.
      if (!target.contains(viewport) && !viewport.contains(target)) return;
      if (isTyping(target) || target.closest("button, a[href]") !== null) return;
      const scroll = scrollOf(event.key, event.shiftKey, viewport);
      if (scroll === null) return;
      event.preventDefault();
      heading.current = null;
      if ("by" in scroll) viewport.scrollBy(scroll.by);
      else viewport.scrollTo(scroll.to);
    };
    document.addEventListener("keydown", onKey, { capture: true });
    return () => document.removeEventListener("keydown", onKey, { capture: true });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brings a box chosen from the list, on whichever page it is, into view
  useEffect(() => {
    const viewport = viewportRef.current;
    if (selectedId === null || viewport === null) return;
    const box = viewport.querySelector(`[data-item-id="${CSS.escape(selectedId)}"]`);
    if (box === null) return;
    const seen = viewport.getBoundingClientRect();
    const at = box.getBoundingClientRect();
    const fitsAcross = at.left >= seen.left && at.right <= seen.right;
    if (at.top >= seen.top && at.bottom <= seen.bottom && fitsAcross) return;
    viewport.scrollBy({
      top: at.top + at.height / 2 - (seen.top + seen.height / 2),
      left: fitsAcross ? 0 : at.left + at.width / 2 - (seen.left + seen.width / 2),
    });
  }, [selectedId]);

  if (pictures.length === 0) return null;

  const onPage = pictures.map((picture) =>
    sortBoxesForStacking(
      layer.items.flatMap((item) => {
        const outline = picture.outlineOf(item);
        return outline === undefined ? [] : [{ item, box: boxOfPolygon(outline) }];
      }),
    ),
  );
  const selectedPage =
    selectedId === null
      ? -1
      : onPage.findIndex((entries) => entries.some((entry) => entry.item.id === selectedId));
  const selected = onPage[selectedPage]?.find((entry) => entry.item.id === selectedId);
  const at = Math.min(current, pictures.length - 1);

  const pointOf = (
    event: { readonly clientX: number; readonly clientY: number },
    pictureKey: string,
  ) => {
    const bounds = pages.get(pictureKey)?.getBoundingClientRect();
    if (bounds === undefined || bounds.width === 0 || bounds.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
    };
  };

  const boxDuring = (item: DeidentifyItem, box: Box, active: Drag | null = drag): Box => {
    if (active === null || active.kind === "draw" || active.id !== item.id) return box;
    return active.kind === "move"
      ? moveBox(active.origin, active.to.x - active.from.x, active.to.y - active.from.y)
      : resizeBox(active.origin, active.corner, active.to);
  };

  const begin = (event: ReactPointerEvent<HTMLElement>, next: Drag) => {
    try {
      // Keeps the drag coming to its page once the pointer leaves it.
      pages.get(next.pictureKey)?.setPointerCapture(event.pointerId);
    } catch {
      // A pointer that is already gone cannot be held; the drag ends with its next event.
    }
    viewportRef.current?.focus({ preventScroll: true });
    dragRef.current = next;
    setDrag(next);
  };

  const finish = () => {
    const active = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (active === null) return;
    const index = pictures.findIndex((picture) => picture.key === active.pictureKey);
    const picture = pictures[index];
    if (picture === undefined) return;
    if (active.kind === "draw") {
      const box = boxBetween(active.from, active.to);
      if (!isBoxLargeEnough(box)) return;
      onChanges([
        {
          type: "addItem",
          action: layer.defaultMode,
          target: picture.targetOf(polygonOfBox(box)),
        },
      ]);
      return;
    }
    const entry = onPage[index]?.find((candidate) => candidate.item.id === active.id);
    if (entry === undefined) return;
    const box = boxDuring(entry.item, entry.box, active);
    const moved =
      Math.abs(box.x - entry.box.x) +
        Math.abs(box.y - entry.box.y) +
        Math.abs(box.width - entry.box.width) +
        Math.abs(box.height - entry.box.height) >
      0.002;
    if (moved && isBoxLargeEnough(box)) {
      onChanges([{ type: "moveItem", id: active.id, target: picture.targetOf(polygonOfBox(box)) }]);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    heading.current = null;
    if (selected === undefined) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      onSelect(null);
      return;
    }
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      selected.item.source === "manual"
    ) {
      event.preventDefault();
      onSelect(null);
      onChanges([{ type: "removeItem", id: selected.item.id }]);
    }
  };

  /**
   * The page being read: the one holding the chosen box while that box is in sight, or else the
   * one a third of the way down the screen.
   */
  const pageInSight = (viewport: HTMLElement): number => {
    const seen = viewport.getBoundingClientRect();
    const box =
      selectedId === null
        ? null
        : viewport.querySelector(`[data-item-id="${CSS.escape(selectedId)}"]`);
    const boxAt = box?.getBoundingClientRect();
    if (selectedPage !== -1 && boxAt !== undefined) {
      if (boxAt.bottom > seen.top && boxAt.top < seen.bottom) return selectedPage;
    }
    const last = pictures.length - 1;
    if (viewport.scrollTop <= 1) return 0;
    if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1) return last;
    const probe = seen.top + viewport.clientHeight / 3;
    let low = 0;
    let high = last;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const top =
        pages.get(pictures[middle]?.key ?? "")?.getBoundingClientRect().top ??
        Number.POSITIVE_INFINITY;
      if (top <= probe) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  const report = () => {
    frame.current = null;
    const viewport = viewportRef.current;
    if (viewport === null || pictures.length < 2) return;
    const index = pageInSight(viewport);
    if (heading.current !== null) {
      if (index !== heading.current) return;
      heading.current = null;
    }
    if (index !== current) onCurrent(index);
  };

  const goTo = (index: number) => {
    onSelect(null);
    onCurrent(index);
    const viewport = viewportRef.current;
    const target = pages.get(pictures[index]?.key ?? "");
    if (viewport === null || target === undefined) return;
    // The page chosen is the one read on: the keys scroll from it.
    viewport.focus({ preventScroll: true });
    heading.current = index;
    viewport.scrollTo({
      top:
        target.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top +
        viewport.scrollTop -
        COLUMN_PADDING,
      behavior: "smooth",
    });
  };

  /** Zooms, keeping the column at the same place in the document as the pages grow or shrink. */
  const zoomTo = (next: number) => {
    const viewport = viewportRef.current;
    const anchor =
      viewport === null || viewport.scrollHeight === 0
        ? null
        : viewport.scrollTop / viewport.scrollHeight;
    flushSync(() => setZoom(next));
    if (viewport !== null && anchor !== null) {
      viewport.scrollTo({ top: anchor * viewport.scrollHeight });
    }
  };

  const zoomIndex = ZOOM_STEPS.indexOf(zoom);
  const zoomOut = gt("Zoom out");
  const zoomIn = gt("Zoom in");
  const zoomReset = gt("Fit to width");
  const selectedBox = selected === undefined ? null : boxDuring(selected.item, selected.box);

  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-slot="deidentify-canvas">
      {pictures.length > 1 ? (
        <div
          aria-label={gt("Pages")}
          className="flex w-24 shrink-0 flex-col gap-2 overflow-y-auto border-e bg-muted/30 p-2"
          role="navigation"
        >
          {pictures.map((entry, index) => (
            <PageThumbnail
              client={client}
              count={onPage[index]?.filter(({ item }) => item.action !== "keep").length ?? 0}
              current={index === at}
              fileRevision={layer.fileRevision}
              key={entry.key}
              number={index + 1}
              onChoose={() => goTo(index)}
              picture={entry}
            />
          ))}
        </div>
      ) : null}
      <div className="relative min-h-0 min-w-0 flex-1 bg-muted/40">
        <div
          aria-label={gt("Pages")}
          className="size-full overflow-auto p-4 outline-none scrollbar-gutter-both"
          data-testid="deidentify-pages"
          onKeyDown={onKeyDown}
          onScroll={() => {
            if (frame.current === null) frame.current = requestAnimationFrame(report);
          }}
          onScrollEnd={() => {
            heading.current = null;
          }}
          onTouchStart={() => {
            heading.current = null;
          }}
          onWheel={() => {
            heading.current = null;
          }}
          ref={viewportRef}
          role="region"
          tabIndex={0}
        >
          <div className="flex flex-col gap-4">
            {pictures.map((picture, index) => {
              const entries = onPage[index] ?? [];
              const draft =
                drag?.kind === "draw" && drag.pictureKey === picture.key
                  ? boxBetween(drag.from, drag.to)
                  : null;
              return (
                <CanvasPage
                  client={client}
                  editable={editable}
                  eager={index === at || index === selectedPage}
                  index={index}
                  key={picture.key}
                  label={
                    pictures.length > 1 ? gt("Page {number}", { number: index + 1 }) : gt("Page")
                  }
                  onPointerCancel={() => {
                    dragRef.current = null;
                    setDrag(null);
                  }}
                  onPointerDown={(event) => {
                    if (!editable || event.button !== 0) return;
                    onSelect(null);
                    const point = pointOf(event, picture.key);
                    begin(event, {
                      kind: "draw",
                      pictureKey: picture.key,
                      from: point,
                      to: point,
                    });
                  }}
                  onPointerMove={(event) => {
                    const active = dragRef.current;
                    if (active === null) return;
                    const updated = { ...active, to: pointOf(event, active.pictureKey) };
                    dragRef.current = updated;
                    setDrag(updated);
                  }}
                  onPointerUp={finish}
                  pages={pages}
                  picture={picture}
                  revision={revision}
                  view={view}
                  viewport={viewportRef}
                  zoom={zoom}
                >
                  {editable
                    ? entries.map(({ item, box }) => (
                        <ItemBox
                          box={boxDuring(item, box)}
                          dimmed={isDimmedMark(item, activeCategory, selectedId)}
                          editable={editable}
                          item={item}
                          key={item.id}
                          onCornerDown={(corner, event) => {
                            event.stopPropagation();
                            begin(event, {
                              kind: "resize",
                              pictureKey: picture.key,
                              id: item.id,
                              origin: box,
                              corner,
                              to: pointOf(event, picture.key),
                            });
                          }}
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            if (event.button !== 0) return;
                            onSelect(item.id);
                            const point = pointOf(event, picture.key);
                            if (item.source === "manual") {
                              begin(event, {
                                kind: "move",
                                pictureKey: picture.key,
                                id: item.id,
                                origin: box,
                                from: point,
                                to: point,
                              });
                            } else {
                              viewportRef.current?.focus({ preventScroll: true });
                            }
                          }}
                          selected={item.id === selectedId}
                        />
                      ))
                    : null}
                  {draft === null || !editable ? null : (
                    <div
                      className="pointer-events-none absolute rounded-xs border-2 border-dashed border-ring bg-ring/10"
                      data-testid="deidentify-draft"
                      style={placed(draft)}
                    />
                  )}
                  {editable &&
                  index === selectedPage &&
                  selected !== undefined &&
                  selectedBox !== null &&
                  drag === null ? (
                    <div
                      className="absolute z-20 rounded-lg border bg-popover p-1 shadow-md"
                      data-testid="deidentify-box-actions"
                      onPointerDown={(event) => event.stopPropagation()}
                      style={{
                        // From whichever side the box is nearer, so the bar's words stay on the page.
                        ...(selectedBox.x + selectedBox.width / 2 > 0.5
                          ? { right: percent(Math.max(0, 1 - selectedBox.x - selectedBox.width)) }
                          : { left: percent(selectedBox.x) }),
                        ...(selectedBox.y + selectedBox.height > 0.85
                          ? { bottom: `calc(${percent(1 - selectedBox.y)} + 6px)` }
                          : { top: `calc(${percent(selectedBox.y + selectedBox.height)} + 6px)` }),
                      }}
                    >
                      <ActionControl
                        worded
                        action={selected.item.action}
                        onAction={(action) =>
                          onChanges([{ type: "setItemAction", id: selected.item.id, action }])
                        }
                        {...(selected.item.source === "manual"
                          ? {
                              remove: {
                                kind: "delete" as const,
                                onRemove: () => {
                                  onSelect(null);
                                  onChanges([{ type: "removeItem", id: selected.item.id }]);
                                },
                              },
                            }
                          : {})}
                      />
                    </div>
                  ) : null}
                </CanvasPage>
              );
            })}
          </div>
        </div>
        <div className="absolute start-1/2 bottom-3 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-md rtl:translate-x-1/2">
          {pictures.length > 1 ? (
            <>
              <span
                className="px-1.5 text-muted-foreground text-xs tabular-nums"
                data-testid="deidentify-page-counter"
              >
                {gt("{number} / {count}", {
                  number: at + 1,
                  count: pictures.length,
                  $context: "page counter: the page being read and how many there are",
                })}
              </span>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
            </>
          ) : null}
          <SharedTooltipTrigger
            label={zoomOut}
            render={
              <Button
                aria-label={zoomOut}
                disabled={zoomIndex <= 0}
                onClick={() => zoomTo(ZOOM_STEPS[zoomIndex - 1] ?? zoom)}
                size="icon-xs"
                variant="ghost"
              />
            }
          >
            <MinusIcon />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={zoomReset}
            render={
              <Button aria-label={zoomReset} onClick={() => zoomTo(1)} size="xs" variant="ghost" />
            }
          >
            <span className="w-9 text-center tabular-nums">{`${Math.round(zoom * 100)}%`}</span>
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={zoomIn}
            render={
              <Button
                aria-label={zoomIn}
                disabled={zoomIndex >= ZOOM_STEPS.length - 1}
                onClick={() => zoomTo(ZOOM_STEPS[zoomIndex + 1] ?? zoom)}
                size="icon-xs"
                variant="ghost"
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        </div>
      </div>
    </div>
  );
}
