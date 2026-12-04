import { useDirection } from "@base-ui/react/direction-provider";
import { type FoundCategory, matchesFoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type { DeidentifyAction, DeidentifyItem } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { EraserIcon, EyeIcon, Trash2Icon, VenetianMaskIcon } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "~/i18n/messages";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import { itemLabel, numberedLabel, REDACTED_SHOWN } from "./deidentifyLabels";
import { ACTIONS, standInNumbersOf, standInOf, type StandInNumber } from "./deidentifyModel";

/**
 * A redacted field: drawn in outline at the stroke of the mask and eye beside it, so the three
 * weigh the same (a solid bar read as a minus sign).
 */
function RedactIcon(props: ComponentProps<"svg">) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
      {...props}
    >
      <rect height="8" rx="1.5" width="18" x="3" y="8" />
      <path d="M7 12h10" />
    </svg>
  );
}

// Where three words do not fit beside a value the icons stay, with their tooltips: in a
// window under this width, and in a bar `keepBarInside` found wider than its room.
const ACTION_WORD = "hidden text-xs min-[24rem]:inline";

/**
 * A ref for the bar under a value: moves it back inside what it is drawn on where its words
 * make it reach past the edge, and drops the words where even that is not room enough (a slide
 * beside its strip on a phone). The bar is keyed by its place, so this runs for each place.
 */
export const keepBarInside = (bar: HTMLElement | null): void => {
  const frame = bar?.offsetParent;
  if (!bar || !frame) return;
  const edges = frame.getBoundingClientRect();
  const room = Math.min(edges.right, innerWidth) - Math.max(edges.left, 0);
  if (bar.getBoundingClientRect().width > room) {
    for (const word of bar.querySelectorAll<HTMLElement>("[data-slot=deidentify-action-word]")) {
      word.style.display = "none";
    }
  }
  const bounds = bar.getBoundingClientRect();
  const past = Math.min(
    bounds.right - Math.min(edges.right, innerWidth),
    bounds.left - Math.max(edges.left, 0),
  );
  if (past > 0) bar.style.translate = `${-past}px 0`;
};

const ACTION_ICONS = { mask: VenetianMaskIcon, redact: RedactIcon, keep: EyeIcon } as const;

/**
 * The one control that decides what happens to an item, wherever items are shown: the list, a
 * box on a page, a stretch of text, a column. `remove` adds the way to take a mark away.
 */
export function ActionControl({
  action,
  actions = ACTIONS,
  onAction,
  remove,
  scope,
  worded = false,
}: {
  readonly action: DeidentifyAction | null;
  readonly actions?: ReadonlyArray<DeidentifyAction>;
  readonly onAction: (action: DeidentifyAction) => void;
  readonly remove?: { readonly kind: "delete" | "clear"; readonly onRemove: () => void };
  /** What the control acts on, where "Mask" alone would not say: a column, a row. */
  readonly scope?: "column" | "row" | "cells" | "all";
  /** Says each action in a word beside its icon: for the bar that opens under a value. */
  readonly worded?: boolean;
}) {
  const gt = useGT();
  // Interface, not document: it reads in the interface's direction even inside a left-to-right
  // file shown in an Arabic window.
  const direction = useDirection();
  const words: Readonly<Record<DeidentifyAction, string>> = {
    mask: gt("Mask", { $context: "verb, replaces a value with a stand-in" }),
    redact: gt("Redact", { $context: "verb, removes a value for good" }),
    keep: gt("Keep", { $context: "verb, leaves a value as it is" }),
  };
  const labels: Readonly<Record<DeidentifyAction, string>> =
    scope === "column"
      ? { mask: gt("Mask column"), redact: gt("Redact column"), keep: gt("Keep column") }
      : scope === "row"
        ? { mask: gt("Mask row"), redact: gt("Redact row"), keep: gt("Keep row") }
        : scope === "cells"
          ? { mask: gt("Mask cells"), redact: gt("Redact cells"), keep: gt("Keep cells") }
          : scope === "all"
            ? { mask: gt("Mask all"), redact: gt("Redact all"), keep: gt("Keep all") }
            : words;
  const removeLabel =
    remove === undefined
      ? ""
      : remove.kind === "delete"
        ? gt("Delete", { $context: "verb, removes a mark a person made" })
        : scope === "column"
          ? gt("Clear column")
          : scope === "row"
            ? gt("Clear row")
            : gt("Clear", { $context: "verb, removes marks from cells" });
  return (
    <div className="flex items-center gap-1" data-slot="deidentify-action-control" dir={direction}>
      <ToggleGroup
        aria-label={gt("Action", { $context: "what is done with a value" })}
        value={action === null ? [] : [action]}
        onValueChange={(next) => {
          const chosen = next[0];
          if (chosen === "mask" || chosen === "redact" || chosen === "keep") onAction(chosen);
        }}
      >
        {actions.map((option) => {
          const Icon = ACTION_ICONS[option];
          return (
            <SharedTooltipTrigger
              key={option}
              label={labels[option]}
              render={<Toggle aria-label={labels[option]} value={option} />}
            >
              <Icon />
              {worded ? (
                <span className={ACTION_WORD} data-slot="deidentify-action-word">
                  {words[option]}
                </span>
              ) : null}
            </SharedTooltipTrigger>
          );
        })}
      </ToggleGroup>
      {remove === undefined ? null : (
        <SharedTooltipTrigger
          label={removeLabel}
          render={
            <Button
              aria-label={removeLabel}
              onClick={remove.onRemove}
              size="icon-xs"
              variant="ghost-destructive"
            />
          }
        >
          {remove.kind === "delete" ? <Trash2Icon /> : <EraserIcon />}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

/**
 * How a marked stretch looks where the file is shown as it is. A redacted value is covered: a
 * solid bar over letters that are still laid out, so nothing moves when it is set. A pointer
 * over it or keyboard focus on it shows what is under the bar; a touch screen has neither.
 */
export const markTone = (action: DeidentifyAction): string =>
  action === "mask"
    ? "bg-warning/20 decoration-warning underline decoration-2 underline-offset-2"
    : action === "redact"
      ? "bg-foreground text-transparent hover:text-background focus-visible:text-background"
      : "underline decoration-dashed decoration-muted-foreground/70 underline-offset-2";

/**
 * Whether a mark steps back while the list shows one category: it is not of that category and
 * is not the chosen one. It stays in sight and can still be chosen.
 */
export const isDimmedMark = (
  item: DeidentifyItem,
  activeCategory: FoundCategory | null,
  selectedId: string | null,
): boolean => !matchesFoundCategory(item, activeCategory) && item.id !== selectedId;

/** What a screen reader says for a marked value: a redacted one by its kind, never its letters. */
export const markName = (item: DeidentifyItem, resolve: MessageResolver): string =>
  item.action === "redact"
    ? `${itemLabel(item, resolve)} ${resolve(REDACTED_SHOWN)}`
    : itemLabel(item, resolve);

const NO_NUMBERS: ReadonlyMap<string, StandInNumber> = new Map();
const StandInNumbersContext = createContext(NO_NUMBERS);

/** Tells the stand-ins drawn inside it apart by number, from every item of the file. */
export function StandInNumbers({
  items,
  children,
}: {
  readonly items: ReadonlyArray<DeidentifyItem>;
  readonly children: ReactNode;
}) {
  return <StandInNumbersContext value={standInNumbersOf(items)}>{children}</StandInNumbersContext>;
}

/**
 * What a masked item shows where the copy is: the stand-in the last copy wrote, or, before
 * there is one, its kind and number. The number is the app's own and is sent nowhere.
 */
export function useStandInText(): (item: DeidentifyItem) => string {
  const m = useMessages();
  const numbers = use(StandInNumbersContext);
  return (item) => standInOf(item) ?? numberedLabel(item, numbers.get(item.id), m);
}

/** How many details were found in a file that the copy will hide, said in words. */
export function FoundCount({ count }: { readonly count: number }) {
  const gt = useGT();
  return (
    <span
      aria-label={gt(
        "{count, plural, one {{count} personal detail found} other {{count} personal details found}}",
        { count },
      )}
      className="shrink-0 rounded-full bg-warning/20 px-1.5 text-warning-foreground text-xs tabular-nums"
      data-slot="deidentify-found-count"
      role="img"
    >
      {gt("{count, plural, one {{count} found} other {{count} found}}", { count })}
    </span>
  );
}

/**
 * How many places of a file are sent as written because a list of the person's says so. Said
 * wherever a file is about to be given to an AI: a list made for one matter must not send
 * another's words unseen.
 */
export function ListKeptCount({ count }: { readonly count: number }) {
  const gt = useGT();
  return (
    <span
      className="shrink-0 rounded-full border border-dashed px-1.5 text-muted-foreground text-xs tabular-nums"
      data-slot="deidentify-list-kept-count"
    >
      {gt("{count, plural, one {{count} kept by your list} other {{count} kept by your list}}", {
        count,
      })}
    </span>
  );
}

/** What stands in an item's place where the copy is shown. A kept item is shown as it is. */
export function StandIn({ item, className }: { item: DeidentifyItem; className?: string }) {
  const m = useMessages();
  const standInText = useStandInText();
  if (item.action === "redact") {
    return (
      <span
        className={cn("rounded-xs bg-black px-1 font-mono whitespace-nowrap text-white", className)}
        data-stand-in="redact"
        dir="auto"
      >
        {m(REDACTED_SHOWN)}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "rounded-xs border border-warning/50 bg-warning/15 px-1 font-mono whitespace-nowrap text-warning-foreground",
        className,
      )}
      data-stand-in="mask"
      // Apart from the words around it: a stand-in in Arabic text is not reordered by them.
      dir="auto"
    >
      {standInOf(item) ?? (item.source === "manual" ? "•••" : standInText(item))}
    </span>
  );
}

/**
 * A page or picture from the server as an address an `<img>` can show. It is fetched with the
 * session's credentials, and the picture before it stays up until the new one has arrived.
 */
export function useDeidentifyPicture(
  client: DeidentifyClient,
  url: string | null,
  revision: string,
): { readonly address: string | null; readonly loading: boolean } {
  const [shown, setShown] = useState<{
    readonly url: string;
    readonly revision: string;
    readonly address: string | null;
  } | null>(null);
  const held = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the picture with the session's credentials, which an <img> address cannot carry
  useEffect(() => {
    if (url === null) return;
    let live = true;
    void client.picture(url, revision).then((address) => {
      if (!live) {
        if (address !== null) URL.revokeObjectURL(address);
        return;
      }
      if (held.current !== null) URL.revokeObjectURL(held.current);
      held.current = address;
      setShown({ url, revision, address });
    });
    return () => {
      live = false;
    };
  }, [client, url, revision]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the last picture's memory when the view goes away
  useEffect(
    () => () => {
      if (held.current !== null) URL.revokeObjectURL(held.current);
      held.current = null;
    },
    [],
  );
  const current = shown !== null && shown.url === url ? shown : null;
  return {
    // An older state of the same picture stays up while the new one is drawn.
    address: current?.address ?? null,
    loading: url !== null && current?.revision !== revision,
  };
}
