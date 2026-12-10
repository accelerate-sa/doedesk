import {
  type FoundCategory,
  foundCategoryLabel,
  foundGroupCategory,
} from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyFileRef,
  DeidentifyInspection,
  DeidentifyItem,
  DeidentifyLayerChange,
  DeidentifyMode,
} from "@t3tools/contracts";
import { valueKey } from "@t3tools/shared/privacyKnownValues";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileIcon,
  FolderOpenIcon,
  InfoIcon,
  PanelRightIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { lazy, type ReactElement, type ReactNode, Suspense, useEffect, useState } from "react";

import { FileName } from "~/components/FileName";
import { Button } from "~/components/ui/button";
import { Dialog, DialogClose, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";
import { type DeidentifyClient, liveDeidentifyClient } from "~/privacy/deidentifyClient";

import { StandInNumbers } from "./DeidentifyControls";
import { DeidentifyItemRail } from "./DeidentifyItemRail";
import { FAILURE_LABELS, FAMILY_ICONS, partRoleLabel } from "./deidentifyLabels";
import {
  type ItemPlace,
  otherFormsOf,
  searchableTexts,
  type ValueGroup,
  valueGroups,
  type WidenedChoice,
  widenToValues,
} from "./deidentifyModel";
import { NeverHideDialog } from "./NeverHideDialog";
import { OfficeDeidentifyView } from "./OfficeDeidentifyView";
import { SpreadsheetDeidentifyView } from "./SpreadsheetDeidentifyView";
import { TextDeidentifyView } from "./TextDeidentifyView";
import { useDeidentifyStudio } from "./useDeidentifyStudio";
import { pagePicture, VisualDeidentifyCanvas } from "./VisualDeidentifyCanvas";

// A workbook's charts and the text beside its cells are drawn by the code that draws a deck's:
// it is fetched when a workbook that has any is opened.
const WorkbookBeside = lazy(() => import("./office/WorkbookBeside"));

/** Where the open file stands in a list of files being reviewed one after another. */
export interface StudioQueue {
  /** Counted from 1. */
  readonly position: number;
  readonly total: number;
  readonly onPrevious: (() => void) | null;
  readonly onNext: (() => void) | null;
}

type View = "original" | "deidentified";

/** What part of the file is in front of the person. */
interface Location {
  readonly page: number;
  readonly slide: number;
  readonly media: string | null;
  readonly sheet: string | null;
}

const START: Location = { page: 0, slide: 1, media: null, sheet: null };

const nameOf = (file: DeidentifyFileRef): string => {
  const name =
    file.kind === "workspace"
      ? file.path
      : (file.name ?? (file.kind === "attachment" ? file.attachmentId : file.stagedId));
  return name.slice(name.lastIndexOf("/") + 1);
};

const typingInto = (target: EventTarget): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");

function IconAction({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
          size="icon-sm"
          variant="ghost"
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function StudioBody({
  client,
  file,
  chatMode,
  inChatCopy,
  queue,
  selectedId,
  onSelectedId,
  onReviewed,
}: {
  readonly client: DeidentifyClient;
  readonly file: DeidentifyFileRef;
  readonly chatMode: DeidentifyMode | undefined;
  readonly inChatCopy: boolean;
  readonly queue: StudioQueue | undefined;
  readonly selectedId: string | null;
  readonly onSelectedId: (id: string | null) => void;
  readonly onReviewed: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    state,
    scanning,
    downloading,
    change,
    rescan,
    reload,
    download: saveCopy,
  } = useDeidentifyStudio(client, file, chatMode);
  const [neverHide, setNeverHide] = useState<string | null>(null);
  // What the last change did beyond the place it was made at, said until the next change.
  const [notice, setNotice] = useState<
    | { readonly kind: "widened"; readonly choice: WidenedChoice }
    | { readonly kind: "hidden"; readonly words: string; readonly places: number }
    | {
        readonly kind: "bulk";
        readonly category: FoundCategory;
        readonly action: DeidentifyAction;
        /** How many listed values the choice changed. */
        readonly count: number;
        /** What each changed place was set to before, for the way back. */
        readonly before: ReadonlyArray<Pick<DeidentifyItem, "id" | "action">>;
      }
    | null
  >(null);
  // The one category the list is narrowed to. It ends with the file: this is keyed by it.
  const [chosenCategory, setChosenCategory] = useState<FoundCategory | null>(null);
  const [view, setView] = useState<View>("original");
  // Beside the file where there is room for both; a narrow window opens on the file alone.
  const [railOpen, setRailOpen] = useState(
    () => typeof window === "undefined" || window.matchMedia("(min-width: 64rem)").matches,
  );
  const [location, setLocation] = useState<Location>(START);
  // Covering unread graphics changes what the copy covers: the switch waits for the answer.
  const [coverSending, setCoverSending] = useState(false);
  const inspection: DeidentifyInspection | null = state.phase === "ready" ? state.inspection : null;
  const layer = inspection?.layer ?? null;
  const preview = inspection?.preview ?? null;
  const name = inspection?.name ?? nameOf(file);
  const reviewed = layer?.reviewState === "reviewed";
  // A category whose last value is gone narrows to nothing: every category is shown again.
  const activeCategory =
    chosenCategory !== null &&
    layer !== null &&
    valueGroups(layer.items).some((group) => foundGroupCategory(group) === chosenCategory)
      ? chosenCategory
      : null;

  /**
   * Makes changes. A choice made at one mention of a value is made for every mention of it,
   * unless it is made `here`: where the person opened the value to decide one place.
   */
  const apply = (
    requested: ReadonlyArray<DeidentifyLayerChange>,
    options?: { readonly here?: boolean },
  ) => {
    const { changes, widened } =
      layer === null || options?.here === true
        ? { changes: requested, widened: [] }
        : widenToValues(layer, requested);
    const adding = changes.length === 1 && changes[0]?.type === "addItem";
    const covering = changes.some((entry) => entry.type === "setCoverUnreadMarks");
    const known = new Set(layer?.items.map((item) => item.id));
    if (covering) setCoverSending(true);
    void change(changes)
      .then((next) => {
        // A box or stretch just made is the thing the person is working on: it stays chosen.
        const added = adding ? next?.items.find((item) => !known.has(item.id)) : undefined;
        if (added !== undefined && added.target.type !== "cells") onSelectedId(added.id);
      })
      .finally(() => {
        if (covering) setCoverSending(false);
      });
    // Said with the way back to the one place.
    setNotice(widened[0] === undefined ? null : { kind: "widened", choice: widened[0] });
  };

  const onlyHere = (choice: WidenedChoice) => {
    setNotice(null);
    void change(
      choice.others.map((other) => ({
        type: "setItemAction" as const,
        id: other.id,
        action: other.action,
      })),
    );
  };

  /**
   * Decides every place of the listed values at once. In this file only: nothing is put on a
   * list, and no other mention is touched.
   */
  const decideAll = (
    category: FoundCategory,
    groups: ReadonlyArray<ValueGroup>,
    action: DeidentifyAction,
  ) => {
    const changing = groups.filter((group) => group.action !== action);
    const before = changing.flatMap((group) =>
      group.items.flatMap((item) =>
        item.action === action ? [] : [{ id: item.id, action: item.action }],
      ),
    );
    if (before.length === 0) return;
    void change(before.map(({ id }) => ({ type: "setItemAction" as const, id, action })));
    setNotice({ kind: "bulk", category, action, count: changing.length, before });
  };

  const undoDecideAll = (before: ReadonlyArray<Pick<DeidentifyItem, "id" | "action">>) => {
    setNotice(null);
    void change(before.map(({ id, action }) => ({ type: "setItemAction" as const, id, action })));
  };

  /** Hides words wherever they stand: here now, and in every file and message from now on. */
  const hide = (words: string, action: DeidentifyMode) => {
    void change([{ type: "hideValue", phrase: words, action }]).then((next) => {
      if (next === null) {
        toastManager.add(
          stackedThreadToast({ type: "error", title: gt`The words could not be hidden.` }),
        );
        return;
      }
      // Words the person names are one value in any case.
      const value = valueKey(words, true);
      const places = next.items.filter((item) => item.value === value);
      const [first] = places;
      if (first !== undefined) onSelectedId(first.id);
      setNotice({ kind: "hidden", words, places: places.length });
    });
  };

  // A file attached from elsewhere belongs to no folder: only the computer's list keeps a word in it.
  const projectId = file.kind === "workspace" ? file.projectId : null;

  /** Takes words off whichever list keeps them: the folder's first, then this computer's. */
  const hideAgain = async (words: string) => {
    const value = valueKey(words, true);
    const folder = projectId === null ? null : await client.rules({ projectId });
    const inFolder =
      folder?.ok === true && folder.neverHide.some((entry) => valueKey(entry, true) === value);
    const done =
      inFolder && projectId !== null
        ? (await client.rules({ projectId, change: { type: "hideAgain", phrase: words } })).ok
        : (await client.everywhere("hideAgain", words)).ok;
    if (done) {
      await reload();
      return;
    }
    toastManager.add(
      stackedThreadToast({ type: "error", title: gt`The list could not be changed.` }),
    );
  };

  const markReviewed = () => {
    if (layer === null) return;
    if (reviewed) {
      void change([{ type: "setReviewState", state: "unreviewed" }]);
      return;
    }
    void change([{ type: "setReviewState", state: "reviewed" }]).then((next) => {
      if (next?.reviewState !== "reviewed") return;
      onReviewed?.();
      queue?.onNext?.();
    });
  };

  const show = (item: DeidentifyItem) => {
    onSelectedId(item.id);
    setView("original");
    const { target } = item;
    if (target.type === "region") setLocation({ ...location, page: target.page });
    if (target.type === "cells") setLocation({ ...location, sheet: target.sheet });
    if (target.type === "media") setLocation({ ...location, media: target.part });
    if (target.type === "xml" && preview?.type === "office") {
      const filePart = preview.parts.find((candidate) => candidate.name === target.part);
      setLocation({ ...location, media: null, slide: filePart?.number ?? location.slide });
    }
    if (target.type === "xml" && preview?.type === "sheets") {
      // A chart is drawn under its sheet: the sheet comes up with it.
      const filePart = preview.parts?.find((candidate) => candidate.name === target.part);
      const sheet = filePart?.role === "chart" ? preview.sheets[filePart.number - 1] : undefined;
      if (sheet !== undefined) setLocation({ ...location, sheet: sheet.name });
    }
  };

  const placeLabel = (place: ItemPlace): string | null => {
    if (place.type === "page") return gt`Page ${{ number: place.page + 1 }}`;
    if (place.type === "sheet")
      return preview?.type === "sheets" && preview.sheets.length > 1 ? place.name : null;
    if (place.type === "file" || preview === null || preview === undefined) return null;
    if (preview.type !== "office" && preview.type !== "sheets") return null;
    const filePart = preview.parts?.find((candidate) => candidate.name === place.name);
    if (filePart?.role === "slide") return gt`Slide ${{ number: filePart.number }}`;
    if (filePart?.role === "notes") return gt`Notes of slide ${{ number: filePart.number }}`;
    if (filePart === undefined) return place.name.slice(place.name.lastIndexOf("/") + 1);
    // In a deck, what is drawn on a slide is named with its slide: there may be several.
    if (preview.type === "office" && preview.outline?.type === "slides") {
      const { number } = filePart;
      if (filePart.role === "chart") return gt`Chart on slide ${{ number }}`;
      if (filePart.role === "diagram") return gt`Diagram on slide ${{ number }}`;
      if (filePart.role === "workbook") return gt`Chart data on slide ${{ number }}`;
    }
    return partRoleLabel(filePart.role, m);
  };

  const download = async () => {
    if ((await saveCopy()) !== false) return;
    toastManager.add(stackedThreadToast({ type: "error", title: gt`The copy could not be made.` }));
  };

  const reveal = async () => {
    if (await client.reveal(file)) return;
    toastManager.add(
      stackedThreadToast({ type: "error", title: gt`The file could not be shown.` }),
    );
  };

  const onShortcut = useStableCallback((event: KeyboardEvent) => {
    if (event.defaultPrevented || (event.target !== null && typingInto(event.target))) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      markReviewed();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "]" && queue?.onNext) {
      event.preventDefault();
      queue.onNext();
    }
    if (event.key === "[" && queue?.onPrevious) {
      event.preventDefault();
      queue.onPrevious();
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the studio's shortcuts work wherever the focus is, also after the file under it was swapped for the next
  useEffect(() => {
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [onShortcut]);

  const bulkSaid = (said: {
    readonly category: FoundCategory;
    readonly action: DeidentifyAction;
    readonly count: number;
  }): string => {
    const count = said.count;
    const category = foundCategoryLabel(said.category, m);
    if (said.action === "mask") {
      return gt`${plural({ count }, { one: part`Masked ${{ count }} item in ${{ category }}.`, other: part`Masked ${{ count }} items in ${{ category }}.` })}`;
    }
    if (said.action === "redact") {
      return gt`${plural({ count }, { one: part`Redacted ${{ count }} item in ${{ category }}.`, other: part`Redacted ${{ count }} items in ${{ category }}.` })}`;
    }
    return gt`${plural({ count }, { one: part`Kept ${{ count }} item in ${{ category }}.`, other: part`Kept ${{ count }} items in ${{ category }}.` })}`;
  };

  const texts = preview === null ? null : searchableTexts(preview);
  const otherForms = layer === null || texts === null ? [] : otherFormsOf(layer.items, texts);
  const FamilyIcon = layer === null ? FileIcon : FAMILY_ICONS[layer.family];
  const pageCount = preview?.type === "pages" ? preview.pages.length : 1;
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  const revealLabel = isMacPlatform(platform)
    ? gt`Reveal in Finder`
    : platform.toLowerCase().startsWith("win")
      ? gt`Show in Explorer`
      : gt`Show in folder`;
  const stale = layer?.reviewState === "stale";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1.5">
        {queue === undefined ? null : (
          <div className="flex items-center">
            <IconAction
              disabled={queue.onPrevious === null}
              label={gt`Previous file`}
              onClick={() => queue.onPrevious?.()}
            >
              <ChevronLeftIcon className="rtl:rotate-180" />
            </IconAction>
            <span
              className="min-w-10 text-center text-muted-foreground text-xs tabular-nums"
              dir="ltr"
            >
              {`${queue.position} / ${queue.total}`}
            </span>
            <IconAction
              disabled={queue.onNext === null}
              label={gt`Next file`}
              onClick={() => queue.onNext?.()}
            >
              <ChevronRightIcon className="rtl:rotate-180" />
            </IconAction>
          </div>
        )}
        {/* Room for a few letters of the name: on a narrow screen the switches wrap below
            instead of squeezing the name away and its status dot into them. */}
        <div className="flex min-w-28 flex-1 items-center gap-2 ps-1" data-studio-file>
          <FamilyIcon className="size-4 shrink-0 text-muted-foreground" />
          <DialogTitle className="sr-only">{name}</DialogTitle>
          <span aria-hidden="true" className="file-name min-w-0 truncate font-medium text-sm">
            <FileName name={name} />
          </span>
          {layer === null ? null : stale ? (
            <Button
              disabled={scanning}
              onClick={() => void rescan()}
              size="xs"
              variant="warning-outline"
            >
              <RefreshCwIcon />
              <T>File changed</T>
            </Button>
          ) : (
            <SharedTooltipTrigger
              label={gt({ context: "the review matches the file as it is now" })`Synced`}
              render={
                <span
                  aria-label={gt({ context: "the review matches the file as it is now" })`Synced`}
                  className="size-2 shrink-0 rounded-full bg-success"
                  role="img"
                />
              }
            />
          )}
          {layer?.unchecked === true ? (
            <SharedTooltipTrigger
              label={gt`Some parts could not be checked. They stay hidden until you decide.`}
              render={
                <span
                  aria-label={gt`Some parts could not be checked`}
                  className="shrink-0 text-warning-foreground"
                  role="img"
                />
              }
            >
              <TriangleAlertIcon className="size-4" />
            </SharedTooltipTrigger>
          ) : null}
        </div>
        {layer === null ? null : (
          <>
            <ToggleGroup
              aria-label={gt({ context: "which version of the file is shown" })`View`}
              onValueChange={(next) => {
                if (next[0] === "original" || next[0] === "deidentified") setView(next[0]);
              }}
              value={[view]}
            >
              <Toggle value="original">
                <T>Original</T>
              </Toggle>
              <Toggle value="deidentified">
                <T>De-identified</T>
              </Toggle>
            </ToggleGroup>
            <ToggleGroup
              aria-label={gt({ context: "what is done with values by default" })`Mode`}
              // A file reviewed for a chat follows the chat: its default is the chat's mode.
              disabled={chatMode !== undefined}
              title={chatMode === undefined ? undefined : gt`Set by this chat's mode`}
              onValueChange={(next) => {
                if (next[0] === "mask" || next[0] === "redact") {
                  apply([{ type: "setDefaultMode", mode: next[0] }]);
                }
              }}
              value={[layer.defaultMode]}
            >
              <Toggle value="mask">
                <T>Mask</T>
              </Toggle>
              <Toggle value="redact">
                <T>Redact</T>
              </Toggle>
            </ToggleGroup>
            <div className="flex items-center">
              <IconAction
                disabled={downloading}
                label={gt`Download de-identified copy`}
                onClick={() => void download()}
              >
                {downloading ? <Spinner /> : <DownloadIcon />}
              </IconAction>
              {inspection?.canReveal === true ? (
                <IconAction label={revealLabel} onClick={() => void reveal()}>
                  <FolderOpenIcon />
                </IconAction>
              ) : null}
              <IconAction disabled={scanning} label={gt`Re-scan`} onClick={() => void rescan()}>
                {scanning ? <Spinner /> : <ScanSearchIcon />}
              </IconAction>
              <IconAction
                label={railOpen ? gt`Hide items` : gt`Show items`}
                onClick={() => setRailOpen(!railOpen)}
                pressed={railOpen}
              >
                <PanelRightIcon className="rtl:rotate-180" />
              </IconAction>
            </div>
            <Button
              disabled={stale}
              onClick={markReviewed}
              size="sm"
              variant={reviewed ? "outline" : "default"}
            >
              {reviewed ? <CheckIcon /> : null}
              {reviewed ? <T>Reviewed</T> : <T>Mark reviewed</T>}
            </Button>
          </>
        )}
        <DialogClose
          aria-label={gt({ context: "button, closes the dialog" })`Close`}
          render={<Button size="icon-sm" variant="ghost" />}
        >
          <XIcon />
        </DialogClose>
      </header>
      {inChatCopy ? (
        <p
          className="flex shrink-0 items-center gap-2 border-b bg-accent/60 px-3 py-2 text-foreground/85 text-xs"
          data-slot="deidentify-mid-chat-note"
        >
          <InfoIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          {gt`Changes apply to your AI's copy on your next message. Earlier messages keep what was already sent.`}
        </p>
      ) : null}
      {layer?.unchecked === true ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-warning/15 px-3 py-2 text-warning-foreground text-xs"
          data-slot="deidentify-unchecked-banner"
          role="alert"
        >
          <div className="flex min-w-0 items-center gap-2">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0">
              {layer.family === "pdf"
                ? gt`Some pages could not be read, so they are covered to protect your data.`
                : gt`Some parts could not be checked, so they stay hidden until you decide.`}
              {layer.uncheckedReason ? ` ${layer.uncheckedReason}` : ""}
            </span>
          </div>
          <Button
            disabled={scanning}
            onClick={() => void rescan()}
            size="xs"
            variant="warning-outline"
          >
            <RefreshCwIcon />
            {gt`Try again`}
          </Button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {state.phase === "loading" ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner />
          </div>
        ) : null}
        {state.phase === "failed" ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
            <TriangleAlertIcon className="size-6 opacity-60" />
            <p className="text-sm">{m(FAILURE_LABELS[state.reason])}</p>
          </div>
        ) : null}
        {layer !== null && preview !== null ? (
          <StandInNumbers items={layer.items}>
            {preview.type === "text" ? (
              <TextDeidentifyView
                activeCategory={activeCategory}
                layer={layer}
                onChanges={apply}
                onSelect={onSelectedId}
                selectedId={selectedId}
                text={preview.text}
                view={view}
              />
            ) : null}
            {preview.type === "pages" ? (
              <VisualDeidentifyCanvas
                activeCategory={activeCategory}
                client={client}
                current={location.page}
                layer={layer}
                onChanges={apply}
                onCurrent={(page) => setLocation({ ...location, page })}
                onSelect={onSelectedId}
                pictures={preview.pages.map(pagePicture)}
                selectedId={selectedId}
                view={view}
              />
            ) : null}
            {preview.type === "sheets" ? (
              <SpreadsheetDeidentifyView
                beside={
                  preview.parts === undefined ? null : (
                    <Suspense fallback={null}>
                      <WorkbookBeside
                        activeCategory={activeCategory}
                        charts={
                          (
                            preview.sheets.find((sheet) => sheet.name === location.sheet) ??
                            preview.sheets[0]
                          )?.charts ?? []
                        }
                        client={client}
                        layer={layer}
                        onChanges={apply}
                        onSelect={onSelectedId}
                        parts={preview.parts}
                        selectedId={selectedId}
                        view={view}
                      />
                    </Suspense>
                  )
                }
                activeCategory={activeCategory}
                layer={layer}
                onChanges={apply}
                onSheet={(sheet) => setLocation({ ...location, sheet })}
                selectedId={selectedId}
                sheetName={location.sheet}
                sheets={preview.sheets}
                view={view}
              />
            ) : null}
            {preview.type === "office" ? (
              <OfficeDeidentifyView
                activeCategory={activeCategory}
                client={client}
                file={file}
                layer={layer}
                media={preview.media}
                onChanges={apply}
                onOpenMedia={(media) => setLocation({ ...location, media })}
                onSelect={onSelectedId}
                onSlide={(slide) => setLocation({ ...location, slide })}
                openMedia={location.media}
                outline={preview.outline}
                parts={preview.parts}
                selectedId={selectedId}
                slide={location.slide}
                view={view}
              />
            ) : null}
            {railOpen ? (
              <DeidentifyItemRail
                activeCategory={activeCategory}
                coverUnreadBusy={scanning || coverSending}
                coverUnreadMarks={layer.coverUnreadMarks}
                items={layer.items}
                onCategoryChange={setChosenCategory}
                onDecideAll={decideAll}
                mode={layer.defaultMode}
                onChanges={apply}
                onHide={hide}
                onHideAgain={(words) => void hideAgain(words)}
                onNeverHide={setNeverHide}
                onSelect={show}
                otherForms={otherForms}
                pageCount={pageCount}
                placeLabel={placeLabel}
                selectedId={selectedId}
                texts={texts}
              />
            ) : null}
          </StandInNumbers>
        ) : null}
      </div>
      {notice === null ? null : (
        <div
          className="absolute inset-x-0 bottom-3 z-20 mx-auto flex w-fit max-w-[90%] items-center gap-2 rounded-lg border bg-popover py-1.5 ps-3 pe-1.5 text-xs shadow-md"
          data-testid="deidentify-notice"
          role="status"
        >
          <span className="min-w-0 truncate">
            {notice.kind === "widened"
              ? gt`${plural({ count: notice.choice.places }, { one: part`Changed at ${{ count: notice.choice.places }} place of “${{ words: notice.choice.preview }}”.`, other: part`Changed at all ${{ count: notice.choice.places }} places of “${{ words: notice.choice.preview }}”.` })}`
              : notice.kind === "bulk"
                ? bulkSaid(notice)
                : gt`${plural({ count: notice.places }, { "=0": part`“${{ words: notice.words }}” is hidden in every file and message from now on.`, one: part`“${{ words: notice.words }}” is hidden at ${{ count: notice.places }} place here, and in every file and message from now on.`, other: part`“${{ words: notice.words }}” is hidden at ${{ count: notice.places }} places here, and in every file and message from now on.` })}`}
          </span>
          {notice.kind === "widened" ? (
            <Button onClick={() => onlyHere(notice.choice)} size="xs" variant="outline">
              {gt({ context: "button, limits a choice to one place" })`Only here`}
            </Button>
          ) : null}
          {notice.kind === "bulk" ? (
            <Button onClick={() => undoDecideAll(notice.before)} size="xs" variant="outline">
              {gt({ context: "button, takes back the last change" })`Undo`}
            </Button>
          ) : null}
          <Button
            aria-label={gt({ context: "button, closes a notice" })`Dismiss`}
            onClick={() => setNotice(null)}
            size="icon-xs"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </div>
      )}
      <NeverHideDialog
        client={client}
        onChanged={() => void reload()}
        onClose={() => setNeverHide(null)}
        projectId={projectId}
        words={neverHide}
      />
    </div>
  );
}

/**
 * The studio: one file, shown as it is and as its de-identified copy would be, with everything
 * found in it and the tools to mark more. The file itself is never changed.
 */
export function DeidentifyStudioDialog({
  client = liveDeidentifyClient,
  file,
  open,
  onOpenChange,
  queue,
  onReviewed,
  chatMode,
  inChatCopy = false,
}: {
  readonly client?: DeidentifyClient;
  /** The file to review. Null while nothing is open. */
  readonly file: DeidentifyFileRef | null;
  /**
   * The mode of the chat the file is attached to. The file's default then follows it and cannot
   * be changed here; what is chosen for single values stays. Unset where no chat is involved.
   */
  readonly chatMode?: DeidentifyMode | undefined;
  /**
   * The file is already in the copy of a chat that has been sent: the studio says when a change
   * made now reaches the AI.
   */
  readonly inChatCopy?: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly queue?: StudioQueue;
  /** Told when the person marks the open file reviewed. */
  readonly onReviewed?: () => void;
}) {
  const fileKey = file === null ? "" : JSON.stringify(file);
  const [selection, setSelection] = useState<{ readonly key: string; readonly id: string } | null>(
    null,
  );
  const selectedId = selection !== null && selection.key === fileKey ? selection.id : null;
  return (
    <Dialog
      onOpenChange={(next, details) => {
        // Escape lets go of what is chosen before it closes the studio.
        if (!next && details.reason === "escape-key" && selectedId !== null) {
          details.cancel();
          setSelection(null);
          return;
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogPopup
        bottomStickOnMobile={false}
        className="flex h-[min(92dvh,64rem)] w-[min(96vw,90rem)] max-w-none flex-col overflow-hidden"
        showCloseButton={false}
      >
        {file === null ? null : (
          <StudioBody
            chatMode={chatMode}
            client={client}
            file={file}
            inChatCopy={inChatCopy}
            key={fileKey}
            onReviewed={onReviewed}
            onSelectedId={(id) => setSelection(id === null ? null : { key: fileKey, id })}
            queue={queue}
            selectedId={selectedId}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
