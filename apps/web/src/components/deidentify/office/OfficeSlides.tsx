import type {
  DeidentifyOfficeFill,
  DeidentifyOfficeLayoutPiece,
  DeidentifyOfficeOutline,
  DeidentifyOfficeParagraph,
  DeidentifyOfficeShape,
  DeidentifyOfficeSlide,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

import { Spinner } from "~/components/ui/spinner";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { OfficeBlocks, OfficeParagraph, OfficePicture, OfficeTable } from "./OfficeBlocks";
import { OfficeChart } from "./OfficeChart";
import { type OfficeLayoutStore, useOfficePiece } from "./officeLayoutStore";
import {
  OfficePart,
  OfficeStyles,
  OfficeText,
  useOfficeMarks,
  useOfficePicture,
} from "./OfficeMarks";
import { borderCss, colorOf, fillCss, FULL_SCALE, u } from "./officeStyle";

type SlidesOutline = Extract<DeidentifyOfficeOutline, { type: "slides" }>;

const THUMB_WIDTH = 112;

const scaleVar = (scale: number): CSSProperties => ({ ["--u" as string]: `${scale}px` });

const CLIPS = {
  triangle: "polygon(50% 0, 100% 100%, 0 100%)",
  diamond: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)",
} as const;

const ANCHORS = { top: "justify-start", middle: "justify-center", bottom: "justify-end" } as const;

/** A fill that is a picture needs its picture fetched: the address it was fetched to, or null. */
const usePictureFill = (fill: DeidentifyOfficeFill | null | undefined): string | null =>
  useOfficePicture(fill?.type === "picture" ? fill.media : null);

function Shape({ shape }: { readonly shape: DeidentifyOfficeShape }) {
  const picture = usePictureFill(shape.fill);
  const { geometry } = shape;
  const turned = [
    shape.rotation === undefined ? "" : `rotate(${shape.rotation}deg)`,
    // Text is never mirrored: a flipped shape keeps its words the right way round.
    shape.text === undefined && shape.flipH === true ? "scaleX(-1)" : "",
    shape.text === undefined && shape.flipV === true ? "scaleY(-1)" : "",
  ]
    .filter((step) => step !== "")
    .join(" ");
  const frame: CSSProperties = {
    left: u(shape.x),
    top: u(shape.y),
    width: u(shape.width),
    height: u(shape.height),
    transform: turned === "" ? undefined : turned,
  };
  if (geometry === "line") {
    return (
      <svg aria-hidden="true" className="absolute overflow-visible" style={frame}>
        <line
          stroke={colorOf(shape.line?.color) ?? "#000000"}
          strokeDasharray={shape.line?.style === undefined ? undefined : "6 4"}
          style={{ strokeWidth: u(shape.line?.width ?? 1) }}
          x1="0"
          x2="100%"
          y1="0"
          y2="100%"
        />
      </svg>
    );
  }
  const inside = (
    <>
      {shape.picture === undefined ? null : (
        <OfficePicture
          className="absolute inset-0 size-full"
          label={shape.picture.label}
          media={shape.picture.media}
        />
      )}
      {shape.chart === undefined ? null : (
        <OfficeChart chart={shape.chart} height={shape.height} width={shape.width} />
      )}
      {shape.table === undefined ? null : <OfficeTable block={shape.table} fill />}
      {shape.text === undefined ? null : (
        <div
          className={cn(
            "flex size-full flex-col",
            ANCHORS[shape.text.anchor],
            !shape.text.wrap && "[&_p]:whitespace-pre",
          )}
          style={{
            paddingLeft: u(shape.text.insets[0]),
            paddingTop: u(shape.text.insets[1]),
            paddingRight: u(shape.text.insets[2]),
            paddingBottom: u(shape.text.insets[3]),
          }}
        >
          {shape.text.blocks.map((block, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a laid-out slide never changes
            <OfficeParagraph block={block} key={index} />
          ))}
        </div>
      )}
    </>
  );
  return (
    <div
      className="absolute"
      // What a master or a diagram puts on the slide is its own part's text, marked as its own.
      data-part={shape.part}
      style={{
        ...frame,
        ...fillCss(shape.fill, picture),
        border: borderCss(shape.line),
        borderRadius:
          geometry === "ellipse"
            ? "50%"
            : geometry === "roundRect"
              ? u(Math.min(shape.width, shape.height) * 0.1667)
              : undefined,
        clipPath: geometry === "triangle" || geometry === "diamond" ? CLIPS[geometry] : undefined,
      }}
    >
      {shape.part === undefined ? inside : <OfficePart name={shape.part}>{inside}</OfficePart>}
    </div>
  );
}

/** One slide at its own proportions, every shape where the file puts it. */
function SlideSurface({
  slide,
  size,
  scale,
}: {
  readonly slide: DeidentifyOfficeSlide;
  readonly size: { readonly width: number; readonly height: number };
  readonly scale: number;
}) {
  const picture = usePictureFill(slide.background);
  return (
    <div
      className="relative shrink-0 overflow-hidden bg-white text-black"
      data-part={slide.part}
      data-slot="deidentify-office-slide"
      dir="ltr"
      style={{
        ...scaleVar(scale),
        width: u(size.width),
        height: u(size.height),
        fontSize: u(18),
        ...fillCss(slide.background, picture),
      }}
    >
      <OfficePart name={slide.part}>
        {slide.shapes.map((shape, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- a laid-out slide never changes
          <Shape key={index} shape={shape} />
        ))}
      </OfficePart>
    </div>
  );
}

type Stretch = readonly [start: number, end: number];

/** The stretches of a part's text that a slide draws: what its shapes say of it. */
const drawnOf = (slide: DeidentifyOfficeSlide, part: string): ReadonlyArray<Stretch> => {
  const drawn: Array<Stretch> = [];
  const paragraphs = (blocks: ReadonlyArray<DeidentifyOfficeParagraph>) => {
    for (const block of blocks) {
      for (const inline of block.inlines) {
        if (inline.type === "text") drawn.push([inline.start, inline.end]);
      }
    }
  };
  for (const shape of slide.shapes) {
    if (shape.part !== part) continue;
    paragraphs(shape.text?.blocks ?? []);
    for (const row of shape.table?.rows ?? []) {
      for (const cell of row.cells) {
        paragraphs(cell.blocks.filter((block) => block.type === "paragraph"));
      }
    }
  }
  return drawn;
};

/**
 * What is marked in a part the slide is drawn from and drawn nowhere on it: the words a master
 * keeps for a placeholder, a diagram's data, how a shape is described. It is listed under the
 * slide, so no mark is out of sight. A chart lists its own.
 */
function Undrawn({
  slide,
  part,
  width,
}: {
  readonly slide: DeidentifyOfficeSlide;
  readonly part: string;
  readonly width: number;
}) {
  const marks = useOfficeMarks();
  if (slide.shapes.some((shape) => shape.chart?.part === part)) return null;
  const drawn = drawnOf(slide, part);
  const left = marks
    .spansOf(part)
    .filter((span) => !drawn.some(([start, end]) => span.start < end && span.end > start));
  if (left.length === 0) return null;
  return (
    <div
      className="flex flex-wrap gap-x-2 bg-white px-2 py-1 text-black"
      data-office-undrawn={part}
      data-part={part}
      style={{ ...scaleVar(FULL_SCALE), width, fontSize: u(9) }}
    >
      <OfficePart name={part}>
        {left.map((span) => (
          <OfficeText
            inline={{ type: "text", start: span.start, end: span.end, style: -1 }}
            key={span.start}
          />
        ))}
      </OfficePart>
    </div>
  );
}

const slideOf = (
  piece: DeidentifyOfficeLayoutPiece | null | undefined,
): DeidentifyOfficeSlide | undefined =>
  piece !== null && piece !== undefined && piece.content.type === "slide"
    ? piece.content.slide
    : undefined;

function SlideThumb({
  store,
  outline,
  index,
  current,
  count,
  onPick,
}: {
  readonly store: OfficeLayoutStore;
  readonly outline: SlidesOutline;
  readonly index: number;
  readonly current: boolean;
  readonly count: number;
  readonly onPick: () => void;
}) {
  const gt = useGT();
  const holder = useRef<HTMLButtonElement | null>(null);
  const [seen, setSeen] = useState(index < 6);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws a slide's small picture once it has come near the strip's view
  useEffect(() => {
    const element = holder.current;
    if (element === null || seen) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the slide that is shown in the strip's view
  useEffect(() => {
    if (current) holder.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const part = outline.slides[index]?.part;
  const piece = useOfficePiece(store, seen && part !== undefined ? { type: "part", part } : null);
  const slide = slideOf(piece);
  return (
    <button
      aria-current={current ? "page" : undefined}
      aria-label={gt("Slide {number}", { number: index + 1 })}
      className={cn(
        "relative shrink-0 overflow-hidden rounded-md border bg-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        current ? "border-ring ring-2 ring-ring" : "border-border hover:border-foreground/30",
      )}
      data-hidden={count}
      data-slide={index + 1}
      onClick={onPick}
      ref={holder}
      style={{ width: THUMB_WIDTH, height: (THUMB_WIDTH * outline.height) / outline.width }}
      type="button"
    >
      {slide === undefined || piece === null || piece === undefined ? null : (
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 block select-none">
          <OfficeStyles styles={piece.styles}>
            <SlideSurface scale={THUMB_WIDTH / outline.width} size={outline} slide={slide} />
          </OfficeStyles>
        </span>
      )}
      <span className="absolute start-1 bottom-1 rounded-sm bg-black/60 px-1 text-3xs text-white tabular-nums">
        {index + 1}
      </span>
      {count > 0 ? (
        <span className="absolute end-1 top-1 rounded-full bg-warning px-1 font-medium text-3xs text-black tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}

/**
 * A PowerPoint file as slides: a strip of small slides to move between, the chosen slide at its
 * own proportions, and its speaker's notes underneath. Only the slide in front of the person and
 * the small ones in view are ever fetched.
 */
export function OfficeSlidesView({
  store,
  outline,
  current,
  onCurrent,
  countOn,
  renderSurface,
  loose,
}: {
  readonly store: OfficeLayoutStore;
  readonly outline: SlidesOutline;
  /** The slide that is shown, counted from 0. */
  readonly current: number;
  readonly onCurrent: (index: number) => void;
  /** How many items a part still hides. */
  readonly countOn: (part: string) => number;
  readonly renderSurface: (children: ReactNode) => ReactNode;
  readonly loose: ReactNode;
}) {
  const gt = useGT();
  const stage = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<{ readonly width: number; readonly height: number } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the room there is, so the slide is drawn as large as fits
  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    return observeResize(element, ([entry]) => {
      if (entry !== undefined) {
        setRoom({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
  }, []);
  const index = Math.max(0, Math.min(current, outline.slides.length - 1));
  const entry = outline.slides[index];
  const piece = useOfficePiece(
    store,
    entry === undefined ? null : { type: "part", part: entry.part },
  );
  const slide = slideOf(piece);
  // One size for the whole deck: a slide with notes is not drawn smaller than one without.
  const hasNotes = outline.slides.some((each) => each.notes !== null);
  const scale =
    room === null
      ? FULL_SCALE * 0.6
      : Math.max(
          0.25,
          Math.min(
            FULL_SCALE * 1.5,
            (room.width - 32) / outline.width,
            // The notes keep a share of the height, so they are seen without scrolling.
            (room.height * (hasNotes ? 0.74 : 1) - 32) / outline.height,
          ),
        );
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {outline.slides.length > 1 ? (
        <div
          aria-label={gt("Slides")}
          className="flex shrink-0 flex-col gap-2 overflow-y-auto border-e bg-muted/30 p-2"
          role="navigation"
        >
          {outline.slides.map((each, at) => (
            <SlideThumb
              count={countOn(each.part) + (each.notes === null ? 0 : countOn(each.notes))}
              current={at === index}
              index={at}
              key={each.part}
              onPick={() => onCurrent(at)}
              outline={outline}
              store={store}
            />
          ))}
        </div>
      ) : null}
      <div
        className="min-h-0 min-w-0 flex-1 overflow-auto bg-muted/40 scrollbar-gutter-both"
        ref={stage}
      >
        {renderSurface(
          <div className="flex min-w-max flex-col items-center gap-3 p-4">
            {slide === undefined || piece === null || piece === undefined ? (
              <div
                className="flex items-center justify-center bg-white shadow-sm ring-1 ring-black/10"
                style={{ width: outline.width * scale, height: outline.height * scale }}
              >
                {piece === undefined ? <Spinner className="size-4" /> : null}
              </div>
            ) : (
              <OfficeStyles styles={piece.styles}>
                <div className="shadow-sm ring-1 ring-black/10">
                  <SlideSurface scale={scale} size={outline} slide={slide} />
                </div>
                {slide.unseen.length === 0 ? null : (
                  <div
                    className="bg-white text-black empty:hidden"
                    data-part={slide.part}
                    style={{ ...scaleVar(FULL_SCALE), width: outline.width * scale }}
                  >
                    <OfficePart name={slide.part}>
                      <OfficeBlocks blocks={slide.unseen} />
                    </OfficePart>
                  </div>
                )}
                {slide.drawnFrom.map((part) => (
                  <Undrawn key={part} part={part} slide={slide} width={outline.width * scale} />
                ))}
                {slide.notes === null ? null : (
                  <section
                    aria-label={gt("Speaker notes")}
                    className="bg-white p-4 text-black shadow-sm ring-1 ring-black/10"
                    data-office-region="notes"
                    data-part={slide.notes.part}
                    style={{ ...scaleVar(FULL_SCALE), width: outline.width * scale }}
                  >
                    <OfficePart name={slide.notes.part}>
                      <OfficeBlocks blocks={slide.notes.blocks} />
                    </OfficePart>
                  </section>
                )}
              </OfficeStyles>
            )}
          </div>,
        )}
        {loose === null ? null : <div className="flex flex-col p-4 pt-0">{loose}</div>}
      </div>
    </div>
  );
}
