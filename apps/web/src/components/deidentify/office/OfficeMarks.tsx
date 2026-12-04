import type { FoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyItem,
  DeidentifyLayer,
  DeidentifyOfficeInline,
  DeidentifyOfficeMedia,
  DeidentifyOfficePart,
  DeidentifyOfficeTextStyle,
} from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { createContext, type ReactNode, use, useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { cutAtLtrRuns, groupByLtrRun, ltrRunsIn, type TextRange } from "~/lib/ltrRuns";
import { cn } from "~/lib/utils";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import {
  ActionControl,
  isDimmedMark,
  keepBarInside,
  markName,
  StandIn,
} from "../DeidentifyControls";
import { spansIn, type TextSpan } from "../deidentifyModel";
import { textStyleCss } from "./officeStyle";

/**
 * Marks on a laid-out page or slide. Every stretch of text is drawn from its part's text by the
 * same count an item's target uses, so a mark covers exactly the characters a copy replaces,
 * however the stretch is styled or split between runs.
 */

export interface OfficeMarkRange {
  readonly part: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The file's pictures as they were fetched, each once for however many places draw it: a logo
 * of the master is on every slide, large and small.
 */
class PictureCache {
  readonly #server: DeidentifyClient;
  readonly #held = new Map<
    string,
    { revision: string; address: string | null; arriving: Promise<void> }
  >();

  constructor(server: DeidentifyClient) {
    this.#server = server;
  }

  /** The picture as it was last fetched, which may be of an earlier state of the file. */
  peek(url: string): string | null {
    return this.#held.get(url)?.address ?? null;
  }

  /** Resolves once the picture of this state of the file is the one `peek` gives. */
  want(url: string, revision: string): Promise<void> {
    const held = this.#held.get(url);
    if (held !== undefined && held.revision === revision) return held.arriving;
    const entry = {
      revision,
      address: held?.address ?? null,
      arriving: this.#server.picture(url, revision).then((address) => {
        // Asked for again since: the answer to the later asking is the one that is kept.
        if (this.#held.get(url) !== entry) {
          if (address !== null) URL.revokeObjectURL(address);
          return;
        }
        const before = entry.address;
        entry.address = address;
        if (before !== null) URL.revokeObjectURL(before);
      }),
    };
    this.#held.set(url, entry);
    return entry.arriving;
  }

  release(): void {
    for (const entry of this.#held.values()) {
      if (entry.address !== null) URL.revokeObjectURL(entry.address);
    }
    this.#held.clear();
  }
}

interface Marks {
  /** Where the file's pictures are fetched from. */
  readonly pictures: PictureCache;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  readonly selectedId: string | null;
  /** The one category the list shows: marks of any other step back. */
  readonly activeCategory: FoundCategory | null;
  /** False for a small picture of a slide: its marks are shown and nothing can be done to them. */
  readonly interactive: boolean;
  readonly textOf: (part: string) => string;
  readonly spansOf: (part: string) => ReadonlyArray<TextSpan>;
  readonly mediaOf: (part: string) => DeidentifyOfficeMedia | undefined;
  readonly onChoose: (id: string, element: HTMLElement) => void;
  readonly onOpenMedia: (part: string) => void;
}

const MarksContext = createContext<Marks | null>(null);

export const useOfficeMarks = (): Marks => {
  const marks = use(MarksContext);
  if (marks === null) throw new Error("A laid-out file is drawn inside its marks.");
  return marks;
};

/**
 * What every drawing of a file's pages or slides needs to know of its marks: each part's text,
 * what is marked in it, and the file's pictures. What is drawn straight inside it shows its
 * marks and does nothing with them: a strip of small slides. An `OfficeMarkSurface` inside it
 * is where they are acted on.
 */
export function OfficeMarksProvider({
  client,
  parts,
  media,
  layer,
  view,
  selectedId,
  activeCategory,
  onOpenMedia,
  children,
}: {
  readonly activeCategory: FoundCategory | null;
  readonly client: DeidentifyClient;
  readonly parts: ReadonlyArray<DeidentifyOfficePart>;
  readonly media: ReadonlyArray<DeidentifyOfficeMedia>;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  readonly selectedId: string | null;
  readonly onOpenMedia: (part: string) => void;
  readonly children: ReactNode;
}) {
  const texts = new Map(parts.map((part) => [part.name, part.text]));
  const byPart = new Map<string, Array<DeidentifyItem>>();
  for (const item of layer.items) {
    if (item.target.type !== "xml") continue;
    const list = byPart.get(item.target.part) ?? [];
    list.push(item);
    byPart.set(item.target.part, list);
  }
  const spans = new Map(
    [...byPart].map(([part, items]) => [
      part,
      spansIn(items, texts.get(part)?.length ?? 0, (item) =>
        item.target.type === "xml" ? item.target : undefined,
      ),
    ]),
  );
  const mediaByPart = new Map(media.map((entry) => [entry.part, entry]));
  const [pictures] = useState(() => new PictureCache(client));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the fetched pictures' memory when the file is closed
  useEffect(() => () => pictures.release(), [pictures]);
  return (
    <MarksContext
      value={{
        pictures,
        layer,
        view,
        selectedId,
        activeCategory,
        interactive: false,
        textOf: (part) => texts.get(part) ?? "",
        spansOf: (part) => spans.get(part) ?? [],
        mediaOf: (part) => mediaByPart.get(part),
        onChoose: () => undefined,
        onOpenMedia,
      }}
    >
      {children}
    </MarksContext>
  );
}

/**
 * One of the file's pictures as an address an `<img>` can show, as the copy would show it when
 * the copy is what is looked at. Null until it has been fetched, and for a picture that cannot
 * be opened.
 */
export function useOfficePicture(part: string | null | undefined): string | null {
  const marks = useOfficeMarks();
  const entry = part === null || part === undefined ? undefined : marks.mediaOf(part);
  const url = entry === undefined || entry.size === null ? null : entry.urls[marks.view];
  const revision = marks.view === "original" ? marks.layer.fileRevision : marks.layer.revision;
  const { pictures } = marks;
  const [shown, setShown] = useState<{ readonly url: string; readonly address: string | null }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the picture with the session's credentials, which an <img> address cannot carry
  useEffect(() => {
    if (url === null) return;
    let live = true;
    void pictures.want(url, revision).then(() => {
      if (live) setShown({ url, address: pictures.peek(url) });
    });
    return () => {
      live = false;
    };
  }, [pictures, url, revision]);
  // What was fetched of an earlier state of the file stays up until this one has arrived.
  return shown !== undefined && shown.url === url ? shown.address : null;
}

const StylesContext = createContext<ReadonlyArray<DeidentifyOfficeTextStyle>>([]);

/** The styles the `style` numbers of one piece of the layout name. */
export function OfficeStyles({
  styles,
  children,
}: {
  readonly styles: ReadonlyArray<DeidentifyOfficeTextStyle>;
  readonly children: ReactNode;
}) {
  return <StylesContext value={styles}>{children}</StylesContext>;
}

export const useOfficeStyle = (index: number): DeidentifyOfficeTextStyle | undefined =>
  use(StylesContext)[index];

const PartContext = createContext<string | null>(null);

/** The part whose text the stretches inside count into. */
export function OfficePart({
  name,
  children,
}: {
  readonly name: string;
  readonly children: ReactNode;
}) {
  return <PartContext value={name}>{children}</PartContext>;
}

/**
 * Marks drawn on paper. A page is white whatever the app's theme, so these are fixed colours
 * and not the theme's own.
 */
const paperTone = (action: DeidentifyAction): string =>
  action === "mask"
    ? "bg-paper-mark/45 underline decoration-paper-mark-line decoration-2 underline-offset-2"
    : action === "redact"
      ? "bg-black text-transparent hover:text-white focus-visible:text-white"
      : "underline decoration-dashed decoration-paper-faint underline-offset-2";

const PAPER_STAND_IN = "border-paper-mark-line/60 bg-paper-stand-in text-paper-stand-in-ink";

const reveal = (element: HTMLElement | null) => {
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

/** The first span that ends after `offset`: spans are in order and apart. */
const firstSpanAfter = (spans: ReadonlyArray<TextSpan>, offset: number): number => {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((spans[middle] as TextSpan).end <= offset) low = middle + 1;
    else high = middle;
  }
  return low;
};

/** One stretch of a part's text in its own style, with what is marked in it. */
export function OfficeText({
  inline,
}: {
  readonly inline: Extract<DeidentifyOfficeInline, { type: "text" }>;
}) {
  const marks = useOfficeMarks();
  const m = useMessages();
  const part = use(PartContext);
  const style = useOfficeStyle(inline.style);
  if (part === null) return null;
  const text = marks.textOf(part);
  const spans = marks.spansOf(part);
  const here: Array<TextSpan> = [];
  for (let index = firstSpanAfter(spans, inline.start); index < spans.length; index += 1) {
    const span = spans[index] as TextSpan;
    if (span.start >= inline.end) break;
    here.push(span);
  }
  // Text the file's own program does not show is drawn only where something in it is marked.
  if (inline.quiet !== undefined && here.length === 0) return null;
  const editable = marks.view === "original";
  const pieces: Array<ReactNode> = [];
  let cursor = inline.start;
  const plain = (to: number) => {
    if (to <= cursor) return;
    pieces.push(
      <span data-offset={cursor} key={cursor}>
        {text.slice(cursor, to)}
      </span>,
    );
    cursor = to;
  };
  for (const span of here) {
    const from = Math.max(span.start, inline.start);
    const to = Math.min(span.end, inline.end);
    plain(from);
    const { item } = span;
    if (!editable && item.action === "keep") {
      plain(to);
      continue;
    }
    if (!editable) {
      // What stands in a value's place is drawn once, where the value starts.
      if (span.start >= inline.start) {
        pieces.push(
          // A little smaller than the words around it, so the line keeps its height.
          <span key={from} style={{ fontSize: "0.85em" }}>
            <StandIn className={PAPER_STAND_IN} item={item} />
          </span>,
        );
      }
      cursor = to;
      continue;
    }
    const chosen = item.id === marks.selectedId;
    const dimmed = isDimmedMark(item, marks.activeCategory, marks.selectedId);
    pieces.push(
      marks.interactive ? (
        <mark
          aria-label={markName(item, m)}
          aria-pressed={chosen}
          className={cn(
            "cursor-pointer rounded-xs text-inherit data-[selected=true]:ring-2 data-[selected=true]:ring-paper-focus data-[selected=true]:ring-inset",
            paperTone(item.action),
            dimmed && "opacity-35",
          )}
          data-action={item.action}
          data-covered={item.action === "redact" ? "" : undefined}
          data-dimmed={dimmed ? "true" : undefined}
          data-item-id={item.id}
          data-offset={from}
          data-selected={chosen}
          key={from}
          onClick={(event) => {
            if (window.getSelection()?.isCollapsed === false) return;
            marks.onChoose(item.id, event.currentTarget);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.currentTarget.click();
          }}
          ref={chosen ? reveal : undefined}
          role="button"
          tabIndex={0}
        >
          {text.slice(from, to)}
        </mark>
      ) : (
        <mark
          className={cn("text-inherit", paperTone(item.action), dimmed && "opacity-35")}
          data-covered={item.action === "redact" ? "" : undefined}
          data-dimmed={dimmed ? "true" : undefined}
          key={from}
          {...(item.action === "redact" ? { "aria-label": markName(item, m), role: "img" } : {})}
        >
          {text.slice(from, to)}
        </mark>
      ),
    );
    cursor = to;
  }
  plain(inline.end);
  return (
    <span
      className={cn(
        inline.deleted === true && "text-paper-struck line-through",
        inline.quiet !== undefined &&
          "mx-0.5 rounded-xs bg-paper-tint px-0.5 font-mono text-paper-faint",
      )}
      data-quiet={inline.quiet}
      style={{
        ...textStyleCss(style),
        ...(inline.quiet === undefined ? {} : { fontSize: "0.8em" }),
      }}
    >
      {pieces}
    </span>
  );
}

type TextInline = Extract<DeidentifyOfficeInline, { type: "text" }>;

const isShownText = (inline: DeidentifyOfficeInline | undefined): inline is TextInline =>
  inline?.type === "text" && inline.quiet === undefined;

/**
 * A paragraph's inlines with each left-to-right value in it as one group, however many
 * stretches the file wrote the value in: a phone number in an Arabic line keeps its order.
 */
export function useInlineRuns(
  inlines: ReadonlyArray<DeidentifyOfficeInline>,
  rightToLeft: boolean,
): ReadonlyArray<{
  readonly run: TextRange | null;
  readonly inlines: ReadonlyArray<DeidentifyOfficeInline>;
}> {
  const marks = useOfficeMarks();
  const part = use(PartContext);
  if (part === null) return [{ run: null, inlines }];
  const text = marks.textOf(part);
  const groups: Array<{
    readonly run: TextRange | null;
    readonly inlines: ReadonlyArray<DeidentifyOfficeInline>;
  }> = [];
  for (let index = 0; index < inlines.length;) {
    const first = inlines[index];
    if (!isShownText(first)) {
      if (first !== undefined) groups.push({ run: null, inlines: [first] });
      index += 1;
      continue;
    }
    // Stretches that follow one another in the part's text are read as one.
    const stretch = [first];
    for (let next = inlines[index + stretch.length]; isShownText(next);) {
      if (next.start !== (stretch.at(-1) as TextInline).end) break;
      stretch.push(next);
      next = inlines[index + stretch.length];
    }
    index += stretch.length;
    const from = first.start;
    const runs = ltrRunsIn(text.slice(from, (stretch.at(-1) as TextInline).end), rightToLeft).map(
      (run) => ({ start: run.start + from, end: run.end + from }),
    );
    for (const group of groupByLtrRun(cutAtLtrRuns(stretch, runs))) {
      groups.push({ run: group.run, inlines: group.cuts.map((cut) => cut.piece) });
    }
  }
  return groups;
}

/**
 * False for a paragraph that holds only text its program does not show, none of it marked: it
 * takes no room on the page.
 */
export function useParagraphShown(inlines: ReadonlyArray<DeidentifyOfficeInline>): boolean {
  const marks = useOfficeMarks();
  const part = use(PartContext);
  if (inlines.length === 0) return true;
  if (!inlines.every((inline) => inline.type === "text" && inline.quiet !== undefined)) return true;
  if (part === null) return false;
  const spans = marks.spansOf(part);
  return inlines.some((inline) => {
    if (inline.type !== "text") return false;
    const next = spans[firstSpanAfter(spans, inline.start)];
    return next !== undefined && next.start < inline.end;
  });
}

interface Floating {
  readonly left: number;
  readonly top: number;
}

const SELECTION_ACTIONS: ReadonlyArray<DeidentifyAction> = ["mask", "redact"];

const below = (frame: HTMLElement, bounds: DOMRect): Floating => {
  const within = frame.getBoundingClientRect();
  return {
    left: Math.max(0, Math.min(bounds.left - within.left, within.width - 190)),
    top: bounds.bottom - within.top + 6,
  };
};

/** The stretch of one part's text a selection covers, read from the stretches it touches. */
const rangeOfSelection = (frame: HTMLElement, range: Range): OfficeMarkRange | null => {
  const root =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (root === null || !frame.contains(root)) return null;
  const scope = root.closest("[data-offset]") ?? root;
  const holders = [
    ...(scope.matches("[data-offset]") ? [scope] : []),
    ...scope.querySelectorAll("[data-offset]"),
  ].filter((holder) => range.intersectsNode(holder));
  const first = holders[0];
  const last = holders.at(-1);
  if (first === undefined || last === undefined) return null;
  const part = first.closest("[data-part]")?.getAttribute("data-part");
  if (part === null || part === undefined) return null;
  if (last.closest("[data-part]")?.getAttribute("data-part") !== part) return null;
  const at = (holder: Element) => Number(holder.getAttribute("data-offset"));
  const lengthOf = (holder: Element) => holder.textContent?.length ?? 0;
  // A boundary inside a stretch counts its characters; one on the stretch itself is an edge.
  const within = (holder: Element, node: Node, offset: number) =>
    node.nodeType === Node.TEXT_NODE ? offset : offset > 0 ? lengthOf(holder) : 0;
  const start = first.contains(range.startContainer)
    ? at(first) + within(first, range.startContainer, range.startOffset)
    : at(first);
  const end = last.contains(range.endContainer)
    ? at(last) + within(last, range.endContainer, range.endOffset)
    : at(last) + lengthOf(last);
  return end > start ? { part, start, end } : null;
};

/**
 * Where a file's marks are acted on: it opens the choice of mask, redact and keep under a mark
 * that is clicked, and offers to mark words selected with the mouse.
 */
export function OfficeMarkSurface({
  onSelect,
  onAction,
  onRemove,
  onMark,
  className,
  children,
}: {
  readonly onSelect: (id: string | null) => void;
  readonly onAction: (id: string, action: DeidentifyAction) => void;
  readonly onRemove: (id: string) => void;
  readonly onMark: (range: OfficeMarkRange, action: DeidentifyAction, everywhere: boolean) => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const marks = useOfficeMarks();
  const frame = useRef<HTMLDivElement | null>(null);
  const [picked, setPicked] = useState<(OfficeMarkRange & Floating) | null>(null);
  const [chosen, setChosen] = useState<({ readonly id: string } & Floating) | null>(null);
  const editable = marks.view === "original";
  const selected = marks.layer.items.find((item) => item.id === marks.selectedId);

  const readSelection = () => {
    const within = frame.current;
    const selection = window.getSelection();
    if (within === null || selection === null || selection.rangeCount === 0 || !editable) return;
    const range = selection.getRangeAt(0);
    const found = range.collapsed ? null : rangeOfSelection(within, range);
    if (found === null || marks.textOf(found.part).slice(found.start, found.end).trim() === "") {
      setPicked(null);
      return;
    }
    onSelect(null);
    setChosen(null);
    setPicked({ ...found, ...below(within, range.getBoundingClientRect()) });
  };

  const mark = (action: DeidentifyAction, everywhere: boolean) => {
    if (picked === null) return;
    onMark({ part: picked.part, start: picked.start, end: picked.end }, action, everywhere);
    window.getSelection()?.removeAllRanges();
    setPicked(null);
  };

  return (
    <MarksContext
      value={{
        ...marks,
        interactive: true,
        onChoose: (id, element) => {
          const within = frame.current;
          if (within === null) return;
          onSelect(id);
          setPicked(null);
          setChosen({ id, ...below(within, element.getBoundingClientRect()) });
        },
      }}
    >
      <div
        className={cn("relative", className)}
        data-slot="deidentify-office-surface"
        onKeyUp={readSelection}
        onMouseUp={readSelection}
        ref={frame}
      >
        {children}
        {editable && selected !== undefined && chosen?.id === selected.id ? (
          <span
            className="absolute z-10 rounded-lg border bg-popover p-1 font-sans shadow-md"
            data-testid="deidentify-span-actions"
            dir="ltr"
            key={`${chosen.id}:${chosen.left}:${chosen.top}`}
            ref={keepBarInside}
            style={{ left: chosen.left, top: chosen.top }}
          >
            <ActionControl
              worded
              action={selected.action}
              onAction={(action) => onAction(selected.id, action)}
              {...(selected.source === "manual"
                ? {
                    remove: {
                      kind: "delete" as const,
                      onRemove: () => {
                        onSelect(null);
                        onRemove(selected.id);
                      },
                    },
                  }
                : {})}
            />
          </span>
        ) : null}
        {editable && picked !== null ? (
          <span
            className="absolute z-10 flex items-center gap-1 rounded-lg border bg-popover p-1 font-sans shadow-md"
            data-testid="deidentify-selection-actions"
            dir="ltr"
            key={`${picked.left}:${picked.top}`}
            onMouseUp={(event) => event.stopPropagation()}
            ref={keepBarInside}
            style={{ left: picked.left, top: picked.top }}
          >
            <ActionControl
              worded
              action={null}
              actions={SELECTION_ACTIONS}
              // The words are hidden wherever they stand: a choice about a value, not a place.
              onAction={(action) => mark(action, true)}
            />
            <Button onClick={() => mark("mask", false)} size="xs" variant="ghost">
              <T>Only here</T>
            </Button>
          </span>
        ) : null}
      </div>
    </MarksContext>
  );
}
