import type { FoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyFileRef,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyOfficeMedia,
  DeidentifyOfficeOutline,
  DeidentifyOfficePart,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ImageIcon } from "lucide-react";
import { lazy, Suspense } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import { useDeidentifyPicture } from "./DeidentifyControls";
import { isShownPartRole, partRoleLabel } from "./deidentifyLabels";
import { hiddenCount, hideEverywhere, spansIn } from "./deidentifyModel";
import { MarkedText } from "./MarkedText";
import { mediaPicture, VisualDeidentifyCanvas } from "./VisualDeidentifyCanvas";

// Pages and slides are drawn by code only a Word or PowerPoint file needs: it is fetched when
// the first one is opened.
const OfficeLayoutView = lazy(() => import("./office/OfficeLayoutView"));

function MediaThumbnail({
  client,
  media,
  fileRevision,
  count,
  current,
  onOpen,
}: {
  readonly client: DeidentifyClient;
  readonly media: DeidentifyOfficeMedia;
  readonly fileRevision: string;
  readonly count: number;
  readonly current: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { address } = useDeidentifyPicture(
    client,
    media.size === null ? null : media.urls.original,
    fileRevision,
  );
  const label =
    media.size === null
      ? gt("{name} cannot be opened", { name: media.name })
      : gt("Open {name}", { name: media.name });
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <button
          aria-current={current ? "true" : undefined}
          aria-label={label}
          className={cn(
            "relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
            current ? "border-ring ring-1 ring-ring" : "border-border hover:border-foreground/30",
          )}
          data-media={media.part}
          disabled={media.size === null}
          onClick={onOpen}
          type="button"
        />
      }
    >
      {address === null ? (
        <ImageIcon className="size-4 text-muted-foreground" />
      ) : (
        <img alt="" className="size-full object-cover" draggable={false} src={address} />
      )}
      {count > 0 ? (
        <span className="absolute end-0.5 top-0.5 rounded-full bg-warning px-1 text-3xs font-medium text-black tabular-nums">
          {count}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

/**
 * A Word document as its pages, or a PowerPoint file slide by slide, with the pictures it holds
 * in a strip underneath. A picture opens on the same canvas a PDF page does. A file whose layout
 * could not be read is shown as its text, part by part, and is marked the same way.
 */
export function OfficeDeidentifyView({
  client,
  file,
  outline,
  parts,
  media,
  layer,
  view,
  slide,
  onSlide,
  openMedia,
  onOpenMedia,
  selectedId,
  activeCategory,
  onSelect,
  onChanges,
}: {
  readonly client: DeidentifyClient;
  readonly file: DeidentifyFileRef;
  readonly activeCategory: FoundCategory | null;
  /** How the file is laid out. Undefined for a file that is shown as its text. */
  readonly outline: DeidentifyOfficeOutline | undefined;
  readonly parts: ReadonlyArray<DeidentifyOfficePart>;
  readonly media: ReadonlyArray<DeidentifyOfficeMedia>;
  /** The slide that is shown, counted from 1. A Word document has none. */
  readonly slide: number;
  readonly onSlide: (slide: number) => void;
  /** The embedded picture that is open on the canvas, by its part. */
  readonly openMedia: string | null;
  readonly onOpenMedia: (part: string | null) => void;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onChanges: (changes: ReadonlyArray<DeidentifyLayerChange>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const slides = parts.filter((part) => part.role === "slide");
  const isDeck = slides.length > 0;
  const marked = new Set(
    layer.items.flatMap((item) => (item.target.type === "xml" ? [item.target.part] : [])),
  );
  // A master, a chart's data, who the file says wrote it: listed where something in it is
  // found or marked, and otherwise out of the way.
  const listed = (part: DeidentifyOfficePart) =>
    isShownPartRole(part.role) || marked.has(part.name);
  const shown = parts.filter((part) => listed(part) && (!isDeck || part.number === slide));
  const opened = media.find((entry) => entry.part === openMedia);
  const picture = opened === undefined ? undefined : mediaPicture(opened);

  const itemsOn = (part: string) =>
    hiddenCount(
      layer.items.filter(
        (item) =>
          (item.target.type === "xml" || item.target.type === "media") && item.target.part === part,
      ),
    );

  const mark = (
    partName: string,
    range: { readonly start: number; readonly end: number },
    action: DeidentifyAction,
    everywhere: boolean,
  ) => {
    const part = parts.find((candidate) => candidate.name === partName);
    if (part === undefined) return;
    const everyPlace = everywhere ? hideEverywhere(part.text, range, action) : null;
    if (everyPlace !== null) {
      onChanges([everyPlace]);
      return;
    }
    const marked = layer.items.some(
      (item) =>
        item.source === "manual" &&
        item.target.type === "xml" &&
        item.target.part === part.name &&
        item.target.start === range.start &&
        item.target.end === range.end,
    );
    if (marked) return;
    onChanges([
      {
        type: "addItem",
        action,
        target: { type: "xml", part: part.name, start: range.start, end: range.end },
      },
    ]);
  };

  const partCard = (part: DeidentifyOfficePart) => {
    const caption = partRoleLabel(part.role, m);
    return (
      <section
        className={cn(
          "rounded-lg border bg-background shadow-sm",
          part.role === "slide" ? "min-h-64 p-8" : "p-6",
          caption !== null && "bg-background/70",
        )}
        data-part={part.name}
        key={part.name}
      >
        {caption === null ? null : (
          <h3 className="mb-2 text-muted-foreground text-xs">{caption}</h3>
        )}
        <MarkedText
          activeCategory={activeCategory}
          className="text-sm leading-7"
          onAction={(id, action) => onChanges([{ type: "setItemAction", id, action }])}
          onMark={(range, action, everywhere) => mark(part.name, range, action, everywhere)}
          onRemove={(id) => onChanges([{ type: "removeItem", id }])}
          onSelect={onSelect}
          selectedId={selectedId}
          spans={spansIn(layer.items, part.text.length, (item) =>
            item.target.type === "xml" && item.target.part === part.name ? item.target : undefined,
          )}
          text={part.text}
          view={view}
        />
      </section>
    );
  };

  const canvas =
    picture === undefined ? null : (
      <VisualDeidentifyCanvas
        activeCategory={activeCategory}
        client={client}
        current={0}
        layer={layer}
        onChanges={onChanges}
        onCurrent={() => undefined}
        onSelect={onSelect}
        pictures={[picture]}
        selectedId={selectedId}
        view={view}
      />
    );

  const backLabel = gt("Back to the document");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1">
        {outline === undefined ? (
          picture !== undefined ? (
            canvas
          ) : (
            <>
              {isDeck && slides.length > 1 ? (
                <div
                  aria-label={gt("Slides")}
                  className="flex w-24 shrink-0 flex-col gap-2 overflow-y-auto border-e bg-muted/30 p-2"
                  role="navigation"
                >
                  {slides.map((part) => {
                    const count = itemsOn(part.name);
                    return (
                      <button
                        aria-current={part.number === slide ? "page" : undefined}
                        aria-label={gt("Slide {number}", { number: part.number })}
                        className={cn(
                          "relative aspect-video w-full shrink-0 rounded-md border bg-background text-muted-foreground text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          part.number === slide
                            ? "border-ring ring-1 ring-ring"
                            : "border-border hover:border-foreground/30",
                        )}
                        key={part.name}
                        onClick={() => {
                          onSelect(null);
                          onSlide(part.number);
                        }}
                        type="button"
                      >
                        {part.number}
                        {count > 0 ? (
                          <span className="absolute end-1 top-1 rounded-full bg-warning px-1 text-3xs font-medium text-black">
                            {count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-muted/40 p-4 scrollbar-gutter-both">
                <div className="mx-auto flex max-w-3xl flex-col gap-3">{shown.map(partCard)}</div>
              </div>
            </>
          )
        ) : (
          <>
            {/* The pages stay as they are under an open picture: closing it returns to the place. */}
            <div className="flex min-h-0 min-w-0 flex-1" inert={picture !== undefined}>
              <Suspense
                fallback={
                  <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-muted/40">
                    <Spinner className="size-4" />
                  </div>
                }
              >
                <OfficeLayoutView
                  activeCategory={activeCategory}
                  client={client}
                  file={file}
                  key={layer.fileRevision}
                  layer={layer}
                  loose={
                    !parts.some(
                      (part) => outline.loose.includes(part.name) && listed(part),
                    ) ? null : (
                      <div className="flex w-full max-w-3xl flex-col gap-3 self-center">
                        <h3 className="text-muted-foreground text-xs">
                          <T>Also in this file</T>
                        </h3>
                        {parts
                          .filter((part) => outline.loose.includes(part.name) && listed(part))
                          .map(partCard)}
                      </div>
                    )
                  }
                  media={media}
                  onAction={(id, action) => onChanges([{ type: "setItemAction", id, action }])}
                  onMark={(range, action, everywhere) =>
                    mark(range.part, range, action, everywhere)
                  }
                  onOpenMedia={(part) => {
                    onSelect(null);
                    onOpenMedia(part);
                  }}
                  onRemove={(id) => onChanges([{ type: "removeItem", id }])}
                  onSelect={onSelect}
                  onSlide={onSlide}
                  outline={outline}
                  parts={parts}
                  selectedId={selectedId}
                  slide={slide}
                  view={view}
                />
              </Suspense>
            </div>
            {picture === undefined ? null : (
              <div className="absolute inset-0 z-[2] flex bg-background">{canvas}</div>
            )}
          </>
        )}
      </div>
      {media.length > 0 ? (
        <div
          aria-label={gt("Pictures in this file")}
          className="flex h-16 shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-2"
          role="group"
        >
          {picture !== undefined ? (
            <SharedTooltipTrigger
              label={backLabel}
              render={
                <Button
                  aria-label={backLabel}
                  onClick={() => {
                    onSelect(null);
                    onOpenMedia(null);
                  }}
                  size="icon-sm"
                  variant="ghost"
                />
              }
            >
              <ArrowLeftIcon className="rtl:rotate-180" />
            </SharedTooltipTrigger>
          ) : null}
          {media.map((entry) => (
            <MediaThumbnail
              client={client}
              count={itemsOn(entry.part)}
              current={entry.part === openMedia}
              fileRevision={layer.fileRevision}
              key={entry.part}
              media={entry}
              onOpen={() => {
                onSelect(null);
                onOpenMedia(entry.part);
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
