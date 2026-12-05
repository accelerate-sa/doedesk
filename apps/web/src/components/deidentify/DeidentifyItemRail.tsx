import {
  type FoundCategory,
  foundCategoryLabel,
  foundCategorySummaries,
  foundGroupCategory,
  isPrecautionaryCategory,
} from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyItem,
  DeidentifyLayerChange,
  DeidentifyMode,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PinIcon, QrCodeIcon, ShieldCheckIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { ActionControl } from "./DeidentifyControls";
import { itemLabel } from "./deidentifyLabels";
import {
  type ItemPlace,
  type OtherForm,
  placeOf,
  placesOf,
  type ValueGroup,
  valueGroups,
} from "./deidentifyModel";

const ACTION_DOTS = {
  mask: "bg-warning",
  redact: "bg-foreground",
  keep: "border border-dashed border-muted-foreground bg-transparent",
} as const;
/** Mentions of one value that are not all treated alike. */
const MIXED_DOT = "border border-warning bg-warning/30";

/** Words shorter than this name too much to be hidden wherever they stand. */
const MIN_WORDS = 3;

/**
 * The box that hides words wherever they stand, found by a detector or not: a deal's code name,
 * a name spelled a way no detector knows.
 */
function FindAndHide({
  mode,
  texts,
  onHide,
}: {
  readonly mode: DeidentifyMode;
  readonly texts: ReadonlyArray<string> | null;
  readonly onHide: (words: string, action: DeidentifyMode) => void;
}) {
  const gt = useGT();
  const [typed, setTyped] = useState("");
  const words = typed.trim();
  const valid = words.length >= MIN_WORDS && /\p{L}|\p{N}/u.test(words);
  const places = valid && texts !== null ? placesOf(texts, words) : null;
  return (
    <form
      className="flex shrink-0 flex-col gap-1.5 border-b p-2"
      data-slot="deidentify-find"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onHide(words, mode);
        setTyped("");
      }}
    >
      <div className="flex items-center gap-1.5">
        <Input
          aria-label={gt("Find and hide")}
          dir="auto"
          nativeInput
          onChange={(event) => setTyped(event.currentTarget.value)}
          placeholder={gt("Find words to hide")}
          size="sm"
          type="search"
          value={typed}
        />
        <Button disabled={!valid} size="sm" type="submit" variant="outline">
          {mode === "redact" ? <T>Redact all</T> : <T>Mask all</T>}
        </Button>
      </div>
      {valid ? (
        <p className="text-muted-foreground text-2xs" data-slot="deidentify-find-count">
          {places === null
            ? gt("Scanned pages are searched when you hide the words.")
            : gt(
                "{count, plural, =0 {Not in the text of this file.} one {{count} place in this file.} other {{count} places in this file.}}",
                { count: places },
              )}{" "}
          {gt("Hidden in every file and message from now on.")}
        </p>
      ) : null}
    </form>
  );
}

/** One value and every place it stands: one choice for all of them, or one place at a time. */
function ValueRow({
  group,
  pageCount,
  placeLabel,
  selectedId,
  onSelect,
  onChanges,
  onNeverHide,
  onHideAgain,
}: {
  readonly group: ValueGroup;
  readonly pageCount: number;
  readonly placeLabel: (place: ItemPlace) => string | null;
  readonly selectedId: string | null;
  readonly onSelect: (item: DeidentifyItem) => void;
  readonly onChanges: (
    changes: ReadonlyArray<DeidentifyLayerChange>,
    options?: { readonly here?: boolean },
  ) => void;
  readonly onNeverHide: ((words: string) => void) | null;
  readonly onHideAgain: ((words: string) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [first] = group.items;
  if (first === undefined) return null;
  const several = group.items.length > 1;
  const words = group.words ?? "";
  const at = group.items.findIndex((item) => item.id === selectedId);
  const decide = (action: DeidentifyAction) =>
    onChanges(
      several && group.value !== undefined
        ? [{ type: "setValueAction", value: group.value, action }]
        : [{ type: "setItemAction", id: first.id, action }],
      { here: true },
    );
  const everyKept = group.action === "keep" && group.rule !== "keep";
  return (
    <li
      className="border-b"
      data-action={group.action ?? "mixed"}
      data-item-id={first.id}
      data-places={group.items.length}
      data-rule={group.rule}
      data-slot="deidentify-value"
    >
      <div className={cn("flex items-center gap-1 ps-1 pe-2", at !== -1 && "bg-accent")}>
        {several ? (
          <Button
            aria-expanded={open}
            aria-label={open ? gt("Hide places") : gt("Show places")}
            onClick={() => setOpen(!open)}
            size="icon-xs"
            variant="ghost"
          >
            <ChevronRightIcon
              className={cn("transition-none rtl:rotate-180", open && "rotate-90 rtl:rotate-90")}
            />
          </Button>
        ) : (
          <span className="size-6 shrink-0" />
        )}
        <button
          aria-current={at === -1 ? undefined : "true"}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          // Each click goes to the next place the value stands.
          onClick={() => onSelect(group.items[(at + 1) % group.items.length] ?? first)}
          type="button"
        >
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              group.action === null ? MIXED_DOT : ACTION_DOTS[group.action],
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1 truncate text-muted-foreground text-2xs leading-4">
              {first.origin === "code" ? <QrCodeIcon className="size-3 shrink-0" /> : null}
              <span className="truncate">
                {/* Words of the person's own have no kind a detector gave them. */}
                {group.rule !== undefined && first.kind === "OTHER"
                  ? gt("Added by you")
                  : itemLabel(first, m)}
              </span>
              {several ? (
                <span className="shrink-0 tabular-nums" data-slot="deidentify-value-places">
                  {"· "}
                  {gt("{count, plural, one {{count} place} other {{count} places}}", {
                    count: group.items.length,
                  })}
                </span>
              ) : null}
              {group.rule === "hide" ? (
                <PinIcon
                  aria-label={gt("Always hidden, added by you")}
                  className="size-3 shrink-0"
                  role="img"
                />
              ) : null}
            </span>
            {words === "" ? null : (
              <span
                className={cn(
                  "line-clamp-2 break-all text-xs leading-4 rtl:text-right",
                  group.action === "redact" && "line-through decoration-foreground/60",
                )}
                dir="auto"
              >
                {words}
              </span>
            )}
          </span>
        </button>
        <ActionControl
          action={group.action}
          onAction={decide}
          {...(!several && first.source === "manual"
            ? {
                remove: {
                  kind: "delete" as const,
                  onRemove: () => onChanges([{ type: "removeItem", id: first.id }]),
                },
              }
            : {})}
        />
      </div>
      {group.rule === "keep" && words !== "" ? (
        <p className="flex items-center gap-1 ps-8 pe-2 pb-1.5 text-muted-foreground text-2xs">
          <T>Sent as written: on your list.</T>
          {onHideAgain === null ? null : (
            <Button onClick={() => onHideAgain(words)} size="micro" variant="link">
              <T>Hide again</T>
            </Button>
          )}
        </p>
      ) : null}
      {everyKept && words !== "" && onNeverHide !== null && first.origin !== "code" ? (
        <p className="ps-8 pe-2 pb-1.5 text-2xs">
          <Button onClick={() => onNeverHide(words)} size="micro" variant="link">
            <T>Never hide these words…</T>
          </Button>
        </p>
      ) : null}
      {open && several ? (
        <ul className="border-t bg-muted/40" data-slot="deidentify-value-place-list">
          {group.items.map((item, index) => (
            <li
              className={cn(
                "flex items-center gap-1 ps-8 pe-2",
                item.id === selectedId && "bg-accent",
              )}
              data-action={item.action}
              data-place-of={item.id}
              key={item.id}
            >
              <button
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => onSelect(item)}
                type="button"
              >
                <span className={cn("size-2 shrink-0 rounded-full", ACTION_DOTS[item.action])} />
                <span className="truncate text-muted-foreground">
                  {placeLabel(placeOf(item, pageCount)) ??
                    gt("Place {number}", { number: index + 1 })}
                </span>
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {item.preview}
                </span>
              </button>
              <ActionControl
                action={item.action}
                onAction={(action) =>
                  onChanges([{ type: "setItemAction", id: item.id, action }], { here: true })
                }
                {...(item.source === "manual"
                  ? {
                      remove: {
                        kind: "delete" as const,
                        onRemove: () => onChanges([{ type: "removeItem", id: item.id }]),
                      },
                    }
                  : {})}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

const sharedAction = (groups: ReadonlyArray<ValueGroup>): DeidentifyAction | null => {
  const action = groups[0]?.action ?? null;
  return groups.every((group) => group.action === action) ? action : null;
};

/**
 * Everything found in the file and everything a person marked, one row for each value however
 * many places it stands at. The control beside a value decides every mention of it; opening the
 * row decides one place differently. What is hidden only because it could not be read is listed
 * under the values that were found, closed while there are any.
 */
export function DeidentifyItemRail({
  items,
  mode,
  pageCount,
  placeLabel,
  selectedId,
  onSelect,
  onChanges,
  texts,
  otherForms,
  onHide,
  onNeverHide,
  onHideAgain,
  activeCategory,
  onCategoryChange,
  onDecideAll,
  coverUnreadMarks,
  coverUnreadBusy,
}: {
  /**
   * Whether photos and other marks that are not writing are covered in this file. Undefined for
   * a file that has none to cover, or a server that does not say.
   */
  readonly coverUnreadMarks: boolean | undefined;
  /** The switch waits while the file is scanned or its last change is on its way. */
  readonly coverUnreadBusy: boolean;
  /** The one category shown. Null shows every category. */
  readonly activeCategory: FoundCategory | null;
  readonly onCategoryChange: (category: FoundCategory | null) => void;
  /** Decides every place of the given values, in this file only. */
  readonly onDecideAll: (
    category: FoundCategory,
    groups: ReadonlyArray<ValueGroup>,
    action: DeidentifyAction,
  ) => void;
  readonly items: ReadonlyArray<DeidentifyItem>;
  /** What the file does with a value by default: what the find box hides with. */
  readonly mode: DeidentifyMode;
  readonly pageCount: number;
  /** What a place is called. Nothing for a file that is one place. */
  readonly placeLabel: (place: ItemPlace) => string | null;
  readonly selectedId: string | null;
  readonly onSelect: (item: DeidentifyItem) => void;
  /** `here`: the choice is for the places it names, and is not carried to other mentions. */
  readonly onChanges: (
    changes: ReadonlyArray<DeidentifyLayerChange>,
    options?: { readonly here?: boolean },
  ) => void;
  /** The file's text where the app holds it; null for scanned pages and pictures. */
  readonly texts: ReadonlyArray<string> | null;
  readonly otherForms: ReadonlyArray<OtherForm>;
  readonly onHide: (words: string, action: DeidentifyMode) => void;
  /** Asks to put words on a list of what is never hidden. Null where that is not offered. */
  readonly onNeverHide: ((words: string) => void) | null;
  readonly onHideAgain: ((words: string) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  // What the person last did with the unread section, and what was chosen when they did.
  const [unreadToggle, setUnreadToggle] = useState<{
    readonly open: boolean;
    readonly at: string | null;
  } | null>(null);
  const groups = valueGroups(items);
  const summaries = foundCategorySummaries(groups);
  const shown =
    activeCategory === null
      ? groups
      : groups.filter((group) => foundGroupCategory(group) === activeCategory);
  const decided = shown.filter((group) => group.rule !== "keep");
  const byList = shown.filter((group) => group.rule === "keep");
  // Under one category its values are one list, the unread ones too.
  const unread =
    activeCategory === null
      ? decided.filter((group) => isPrecautionaryCategory(foundGroupCategory(group)))
      : [];
  const entities = decided.filter((group) => !unread.includes(group));
  const selectedUnread = unread.some((group) => group.items.some((item) => item.id === selectedId));
  // Open where nothing else was found, and for an unread mark chosen on the page since the
  // person last opened or closed the section.
  const unreadOpen =
    selectedUnread && unreadToggle?.at !== selectedId
      ? true
      : (unreadToggle?.open ?? entities.length === 0);
  const decideAll = (category: FoundCategory, of: ReadonlyArray<ValueGroup>) =>
    of.length > 1 ? (
      <div data-slot="deidentify-category-bulk">
        <ActionControl
          action={sharedAction(of)}
          onAction={(action) => onDecideAll(category, of, action)}
          scope="all"
        />
      </div>
    ) : null;
  const row = (group: ValueGroup) => (
    <ValueRow
      group={group}
      key={group.key}
      onChanges={onChanges}
      onHideAgain={onHideAgain}
      onNeverHide={onNeverHide}
      onSelect={onSelect}
      pageCount={pageCount}
      placeLabel={placeLabel}
      selectedId={selectedId}
    />
  );
  return (
    <aside aria-label={gt("Items")} className="flex w-80 shrink-0 flex-col border-s bg-background">
      <FindAndHide mode={mode} onHide={onHide} texts={texts} />
      {otherForms.length === 0 ? null : (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1.5">
          <span className="text-muted-foreground text-2xs">
            <T>Also written as</T>
          </span>
          {otherForms.map((form) => (
            <Button
              aria-label={gt(
                "{count, plural, one {Hide {words} too, {count} place} other {Hide {words} too, {count} places}}",
                { words: form.words, count: form.places },
              )}
              data-slot="deidentify-other-form"
              key={form.words}
              onClick={() => onHide(form.words, form.action)}
              size="xs"
              variant="outline"
            >
              <span dir="auto">{form.words}</span>
              <span className="text-muted-foreground tabular-nums">{form.places}</span>
            </Button>
          ))}
        </div>
      )}
      {summaries.length > 1 ||
      summaries.some((summary) => isPrecautionaryCategory(summary.category)) ? (
        <div
          aria-label={gt("Show only", { $context: "label of filters that narrow a list" })}
          className="flex shrink-0 flex-wrap gap-1 border-b px-2 py-1.5"
          data-slot="deidentify-category-filters"
          role="group"
        >
          <Button
            aria-pressed={activeCategory === null}
            data-category="all"
            onClick={() => onCategoryChange(null)}
            size="xs"
            variant={activeCategory === null ? "default" : "outline"}
          >
            {gt("All", { $context: "filter, shows every kind of value" })}
            <span
              className={cn(
                "tabular-nums",
                activeCategory === null ? "opacity-70" : "text-muted-foreground",
              )}
            >
              {groups.length}
            </span>
          </Button>
          {summaries.map((summary) => {
            const active = summary.category === activeCategory;
            return (
              <Button
                aria-pressed={active}
                data-category={summary.category}
                key={summary.category}
                onClick={() => onCategoryChange(active ? null : summary.category)}
                size="xs"
                variant={active ? "default" : "outline"}
              >
                {foundCategoryLabel(summary.category, m)}
                <span
                  className={cn("tabular-nums", active ? "opacity-70" : "text-muted-foreground")}
                >
                  {summary.groups}
                </span>
              </Button>
            );
          })}
        </div>
      ) : null}
      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
          <ShieldCheckIcon className="size-6 opacity-60" />
          <p className="text-xs">
            <T>Nothing found</T>
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {activeCategory !== null && decided.length > 1 ? (
            <div className="flex items-center justify-between gap-2 border-b bg-muted/40 py-1 ps-3 pe-2">
              <span className="min-w-0 truncate text-muted-foreground text-xs">
                {gt("All {count} in {category}", {
                  count: decided.length,
                  category: foundCategoryLabel(activeCategory, m),
                  $context:
                    "label beside buttons that decide every listed item of one category at once; count is 2 or more",
                })}
              </span>
              {decideAll(activeCategory, decided)}
            </div>
          ) : null}
          <ul>{entities.map(row)}</ul>
          {unread.length === 0 ? null : (
            <section data-open={unreadOpen} data-slot="deidentify-unread">
              <div className="sticky top-0 z-[1] flex items-center gap-1 border-b bg-muted/80 ps-1 pe-2 backdrop-blur">
                <button
                  aria-expanded={unreadOpen}
                  className="flex min-w-0 flex-1 items-center gap-1 rounded-md py-1 text-start text-muted-foreground text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => setUnreadToggle({ open: !unreadOpen, at: selectedId })}
                  type="button"
                >
                  <ChevronRightIcon
                    className={cn(
                      "size-3.5 shrink-0 rtl:rotate-180",
                      unreadOpen && "rotate-90 rtl:rotate-90",
                    )}
                  />
                  <span className="truncate">{foundCategoryLabel("unreadable", m)}</span>
                  <span className="tabular-nums">{unread.length}</span>
                </button>
                {unreadOpen ? decideAll("unreadable", unread) : null}
              </div>
              {unreadOpen ? <ul>{unread.map(row)}</ul> : null}
            </section>
          )}
          {byList.length === 0 ? null : (
            <section>
              <h3 className="sticky top-0 z-[1] truncate border-b bg-muted/80 px-3 py-1 text-muted-foreground text-xs backdrop-blur">
                <T>Never hidden, by your list</T>
              </h3>
              <ul>{byList.map(row)}</ul>
            </section>
          )}
        </div>
      )}
      {coverUnreadMarks === undefined ? null : (
        <div
          className="flex shrink-0 items-center gap-3 border-t bg-muted/30 px-3 py-2"
          data-slot="deidentify-cover-unread"
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium text-xs">{gt("Cover unreadable graphics")}</p>
            <p className="text-muted-foreground text-2xs">
              {gt("Also hide photos and non-text graphics in this file.")}
            </p>
          </div>
          <Switch
            aria-label={gt("Cover unreadable graphics")}
            checked={coverUnreadMarks}
            disabled={coverUnreadBusy}
            onCheckedChange={(on) => onChanges([{ type: "setCoverUnreadMarks", on }])}
            size="sm"
          />
        </div>
      )}
    </aside>
  );
}
