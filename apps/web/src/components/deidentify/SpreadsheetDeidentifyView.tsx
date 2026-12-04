import type { FoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyCellsTarget,
  DeidentifyItem,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifySheetCellStyle,
  DeidentifySheetPreview,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { LtrRun } from "~/components/LtrRun";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cutAtLtrRuns, groupByLtrRun, ltrRunsIn } from "~/lib/ltrRuns";
import { cn } from "~/lib/utils";

import { ActionControl, isDimmedMark, markName, markTone, StandIn } from "./DeidentifyControls";
import {
  ACTIONS,
  type CellRange,
  columnLetter,
  columnTargetOf,
  isInRange,
  manualMarksOn,
  markAt,
  rangeBetween,
  rangeTargetOf,
  rowTargetOf,
  segmentsOf,
  sheetMarksOf,
  spansIn,
  stretchesAt,
} from "./deidentifyModel";

const ROWS_AT_A_TIME = 200;
const WIDE_ACTIONS: ReadonlyArray<DeidentifyAction> = ["mask", "redact"];

type Pick =
  | { readonly kind: "column"; readonly column: number }
  | { readonly kind: "row"; readonly row: number }
  | {
      readonly kind: "cells";
      readonly anchor: { readonly row: number; readonly column: number };
      readonly range: CellRange;
    };

interface Floating {
  readonly left: number;
  readonly top: number;
}

const cellTone = (action: DeidentifyAction): string =>
  action === "mask"
    ? "bg-warning/20"
    : action === "redact"
      ? "bg-foreground text-transparent hover:text-background focus-visible:text-background"
      : "";

const headTone = (action: DeidentifyAction | undefined): string =>
  action === "mask"
    ? "bg-warning/30 text-foreground"
    : action === "redact"
      ? "bg-foreground text-background"
      : "bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground";

const COLOR = /^#[0-9a-f]{6}$/u;

/**
 * A cell as its workbook dresses it. A filled cell brings its own ink with it; a cell that is
 * not filled keeps the app's, so a dark theme never draws dark blue on black.
 */
const cellLook = (style: DeidentifySheetCellStyle | undefined): CSSProperties => {
  if (style === undefined) return {};
  const fill = style.fill !== undefined && COLOR.test(style.fill) ? style.fill : undefined;
  const ink = style.color !== undefined && COLOR.test(style.color) ? style.color : undefined;
  return {
    backgroundColor: fill,
    color: fill === undefined ? undefined : (ink ?? "#000000"),
    fontWeight: style.bold === true ? 600 : undefined,
    fontStyle: style.italic === true ? "italic" : undefined,
    textAlign: style.align,
  };
};

/** A column's width as the sheet states it in characters, as CSS pixels a person can read in. */
const columnWidth = (characters: number | null | undefined): number | undefined =>
  characters === null || characters === undefined
    ? undefined
    : Math.max(56, Math.min(480, Math.round(characters * 7 + 16)));

/** A cell's words with no mark in them, each left-to-right value in its own order. */
function PlainCellText({ text }: { readonly text: string }): ReactNode {
  const runs = ltrRunsIn(text);
  if (runs.length === 0) return text;
  return groupByLtrRun(cutAtLtrRuns([{ start: 0, end: text.length }], runs)).map((group) => {
    const [cut] = group.cuts;
    if (cut === undefined) return null;
    const slice = text.slice(cut.piece.start, cut.piece.end);
    return group.run === null ? (
      slice
    ) : (
      <LtrRun key={cut.piece.start} run={group.run}>
        {slice}
      </LtrRun>
    );
  });
}

/** One cell's text, with the values found inside it marked or stood in for. */
function CellText({
  text,
  whole,
  stretches,
  view,
  dimmed,
}: {
  readonly dimmed: (item: DeidentifyItem) => boolean;
  readonly text: string;
  readonly whole: DeidentifyItem | undefined;
  readonly stretches: ReadonlyArray<DeidentifyItem>;
  readonly view: "original" | "deidentified";
}): ReactNode {
  const m = useMessages();
  if (whole !== undefined) {
    if (view === "deidentified" && whole.action !== "keep" && text !== "") {
      return <StandIn item={whole} />;
    }
    // A covered cell is named by its kind: a screen reader does not read out what the bar hides.
    return whole.action === "redact" && text !== "" ? (
      <span aria-label={markName(whole, m)} role="img">
        <PlainCellText text={text} />
      </span>
    ) : (
      <PlainCellText text={text} />
    );
  }
  if (stretches.length === 0) return <PlainCellText text={text} />;
  const spans = spansIn(stretches, text.length, (item) =>
    item.target.type === "cells" && item.target.start !== undefined && item.target.end !== undefined
      ? { start: item.target.start, end: item.target.end }
      : undefined,
  );
  return groupByLtrRun(
    cutAtLtrRuns(
      segmentsOf(text.length, spans).map((segment) => ({ ...segment, from: segment.start })),
      ltrRunsIn(text),
    ),
  ).map((group) => {
    const drawn = group.cuts.map(({ piece: segment }) => {
      const slice = text.slice(segment.start, segment.end);
      const { item } = segment;
      if (item === undefined) return <span key={segment.start}>{slice}</span>;
      if (view === "deidentified") {
        if (item.action === "keep") return <span key={segment.start}>{slice}</span>;
        // What stands in a value's place is drawn once, where the value starts.
        return segment.start === segment.from ? <StandIn item={item} key={segment.start} /> : null;
      }
      return (
        <mark
          className={cn(
            "rounded-xs bg-transparent text-inherit",
            markTone(item.action),
            dimmed(item) && "opacity-35",
          )}
          data-action={item.action}
          data-dimmed={dimmed(item) ? "true" : undefined}
          data-covered={item.action === "redact" ? "" : undefined}
          {...(item.action === "redact" ? { "aria-label": markName(item, m), role: "img" } : {})}
          data-item-id={item.id}
          key={segment.start}
        >
          {slice}
        </mark>
      );
    });
    return group.run === null ? (
      drawn
    ) : (
      <LtrRun key={`run:${group.cuts[0]?.piece.start}`} run={group.run}>
        {drawn}
      </LtrRun>
    );
  });
}

/**
 * A sheet as a grid. A column's header marks the whole column, a row's number the whole row,
 * and a cell (or, with Shift held, a range of them) those cells.
 */
export function SpreadsheetDeidentifyView({
  sheets,
  sheetName,
  onSheet,
  layer,
  view,
  selectedId,
  activeCategory,
  onChanges,
  beside,
}: {
  /** The one category the list shows: cells and stretches marked as any other step back. */
  readonly activeCategory: FoundCategory | null;
  /** What the workbook holds beside the cells of the sheet that is shown, drawn under them. */
  readonly beside?: ReactNode;
  readonly sheets: ReadonlyArray<DeidentifySheetPreview>;
  /** The sheet that is shown. Null shows the first. */
  readonly sheetName: string | null;
  readonly onSheet: (name: string) => void;
  /** The item chosen from the list: its first cell is brought into view. */
  readonly selectedId: string | null;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  readonly onChanges: (changes: ReadonlyArray<DeidentifyLayerChange>) => void;
}) {
  const gt = useGT();
  const frame = useRef<HTMLDivElement | null>(null);
  const [extraRows, setExtraRows] = useState(0);
  const [picked, setPicked] = useState<({ readonly pick: Pick } & Floating) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brings the cells of an item chosen from the list into the scrolled grid's view
  useEffect(() => {
    if (selectedId === null) return;
    frame.current
      ?.querySelector(`[data-item-ids~="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);
  const sheet = sheets.find((candidate) => candidate.name === sheetName) ?? sheets[0];
  if (sheet === undefined) return null;

  const editable = view === "original";
  const dimmed = (item: DeidentifyItem) => isDimmedMark(item, activeCategory, selectedId);
  const rows = sheet.rows.slice(0, ROWS_AT_A_TIME + extraRows);
  const columns = Array.from({ length: sheet.columnCount }, (_, column) => column);
  const marks = sheetMarksOf(layer.items, sheet.name, {
    rows: sheet.rowCount,
    columns: sheet.columnCount,
  });
  const headers = sheet.rows.find((row) => row.index === 0)?.cells ?? [];
  const { look } = sheet;
  // Where cells are merged, the first shows over all of them and the rest are not drawn.
  const merged = new Map<string, { readonly rows: number; readonly columns: number }>();
  const covered = new Set<string>();
  for (const merge of look?.merges ?? []) {
    merged.set(`${merge.row}:${merge.column}`, merge);
    for (let row = merge.row; row < merge.row + merge.rows; row += 1) {
      for (let column = merge.column; column < merge.column + merge.columns; column += 1) {
        if (row !== merge.row || column !== merge.column) covered.add(`${row}:${column}`);
      }
    }
  }
  const pick = editable ? (picked?.pick ?? null) : null;

  const place = (event: MouseEvent<HTMLElement>, next: Pick) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const within = frame.current?.getBoundingClientRect();
    if (within === undefined) return;
    setPicked({
      pick: next,
      left: Math.max(4, bounds.left - within.left),
      top: bounds.bottom - within.top + 4,
    });
  };

  const targetOf = (chosen: Pick): DeidentifyCellsTarget =>
    chosen.kind === "column"
      ? columnTargetOf(sheet.name, chosen.column)
      : chosen.kind === "row"
        ? rowTargetOf(sheet.name, chosen.row)
        : rangeTargetOf(sheet.name, chosen.range);

  /** What decides the picked cells now: a person's own mark on exactly them, or what was found in one cell. */
  const decidingItem = (chosen: Pick): DeidentifyItem | undefined => {
    const own = manualMarksOn(layer.items, targetOf(chosen))[0];
    if (own !== undefined) return own;
    if (chosen.kind !== "cells") return undefined;
    const { range } = chosen;
    if (range.startRow !== range.endRow || range.startColumn !== range.endColumn) return undefined;
    const found = marks.cells.get(`${range.startRow}:${range.startColumn}`);
    return found?.source === "auto" ? found : undefined;
  };

  const act = (chosen: Pick, action: DeidentifyAction) => {
    const item = decidingItem(chosen);
    onChanges([
      item === undefined
        ? { type: "addItem", action, target: targetOf(chosen) }
        : { type: "setItemAction", id: item.id, action },
    ]);
  };

  const clear = (chosen: Pick) => {
    onChanges(
      manualMarksOn(layer.items, targetOf(chosen)).map((item) => ({
        type: "removeItem" as const,
        id: item.id,
      })),
    );
    setPicked(null);
  };

  const deciding = pick === null ? undefined : decidingItem(pick);
  const moreLabel = gt("More rows");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/40">
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="relative w-max min-w-full" ref={frame}>
          {/* The sheet keeps the workbook's own direction, whatever the app's language. */}
          <table
            className={cn(
              "border-separate border-spacing-0 bg-background text-xs",
              look?.rtl === true ? "ml-auto" : "mr-auto",
            )}
            data-slot="deidentify-sheet"
            dir={look?.rtl === true ? "rtl" : "ltr"}
          >
            <thead className="sticky top-0 z-[2]">
              <tr>
                <th className="sticky start-0 z-[3] w-10 border-e border-b bg-muted" />
                {columns.map((column) => {
                  const mark = marks.columns.get(column);
                  const name = headers[column] ?? "";
                  const letter = columnLetter(column);
                  const width = columnWidth(look?.widths[column]);
                  return (
                    <th className="border-e border-b p-0 font-normal" key={column} scope="col">
                      <button
                        aria-label={gt("Column {name}", { name: name === "" ? letter : name })}
                        aria-pressed={pick?.kind === "column" && pick.column === column}
                        className={cn(
                          "flex h-7 w-full min-w-24 items-center gap-1.5 px-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-ring",
                          headTone(mark?.action),
                        )}
                        data-action={mark?.action}
                        data-column={column}
                        data-item-ids={mark?.id}
                        disabled={!editable}
                        onClick={(event) => place(event, { kind: "column", column })}
                        style={width === undefined ? undefined : { minWidth: width, width }}
                        type="button"
                      >
                        <span className="opacity-60">{letter}</span>
                        <span className="truncate font-medium" dir="auto">
                          {name}
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const rowMark = marks.rows.get(row.index);
                return (
                  <tr key={row.index}>
                    <th
                      className="sticky start-0 z-[1] border-e border-b p-0 font-normal"
                      scope="row"
                    >
                      <button
                        aria-label={gt("Row {number}", { number: row.index + 1 })}
                        aria-pressed={pick?.kind === "row" && pick.row === row.index}
                        className={cn(
                          "h-7 w-10 text-center tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-ring",
                          headTone(rowMark?.action),
                        )}
                        data-action={rowMark?.action}
                        data-item-ids={rowMark?.id}
                        data-row={row.index}
                        disabled={!editable}
                        onClick={(event) => place(event, { kind: "row", row: row.index })}
                        type="button"
                      >
                        {row.index + 1}
                      </button>
                    </th>
                    {columns.map((column) => {
                      if (covered.has(`${row.index}:${column}`)) return null;
                      const span = merged.get(`${row.index}:${column}`);
                      const text = row.cells[column] ?? "";
                      const whole = markAt(marks, row.index, column);
                      const inside = stretchesAt(marks, row.index, column);
                      const chosen =
                        pick?.kind === "cells" && isInRange(pick.range, row.index, column);
                      // A number is shown as its format writes it, unless a value inside it is
                      // marked: a mark counts into the value itself.
                      const written = inside.length === 0 ? (row.shown?.[column] ?? null) : null;
                      const tinted = whole !== undefined && view === "original";
                      const faded = tinted && dimmed(whole);
                      // A cell with a value to hide is not cut to the sheet's column: the
                      // person checks the whole value, and the whole of what stands for it.
                      const width =
                        span === undefined && whole === undefined && inside.length === 0
                          ? columnWidth(look?.widths[column])
                          : undefined;
                      return (
                        <td
                          aria-selected={chosen}
                          className={cn(
                            "h-7 max-w-64 truncate border-e border-b px-2 aria-selected:outline-2 aria-selected:-outline-offset-2 aria-selected:outline-ring",
                            editable && "cursor-cell",
                            tinted && cellTone(whole.action),
                            faded && "opacity-35",
                          )}
                          colSpan={span?.columns}
                          data-action={whole?.action}
                          data-covered={tinted && whole.action === "redact" ? "" : undefined}
                          data-cell={`${row.index}:${column}`}
                          data-dimmed={faded ? "true" : undefined}
                          data-item-ids={[whole, ...inside].map((item) => item?.id ?? "").join(" ")}
                          dir="auto"
                          key={column}
                          rowSpan={span?.rows}
                          style={{
                            // A mark's own tint is what the cell says while the file is shown.
                            ...(tinted ? {} : cellLook(look?.styles[row.styles?.[column] ?? 0])),
                            maxWidth: width,
                          }}
                          onClick={(event) => {
                            if (!editable) return;
                            const at = { row: row.index, column };
                            const anchor =
                              event.shiftKey && pick?.kind === "cells" ? pick.anchor : at;
                            place(event, {
                              kind: "cells",
                              anchor,
                              range: rangeBetween(anchor, at),
                            });
                          }}
                        >
                          <CellText
                            dimmed={dimmed}
                            stretches={inside}
                            text={written ?? text}
                            view={view}
                            whole={whole}
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {pick !== null && picked !== null ? (
            <div
              className="absolute z-10 rounded-lg border bg-popover p-1 shadow-md"
              data-testid="deidentify-cells-actions"
              dir="ltr"
              style={{ left: picked.left, top: picked.top }}
            >
              <ActionControl
                worded
                action={deciding?.action ?? null}
                actions={deciding?.source === "auto" ? ACTIONS : WIDE_ACTIONS}
                onAction={(action) => act(pick, action)}
                scope={pick.kind === "cells" ? "cells" : pick.kind}
                {...(deciding?.source === "manual"
                  ? { remove: { kind: "clear" as const, onRemove: () => clear(pick) } }
                  : {})}
              />
            </div>
          ) : null}
        </div>
        {beside}
      </div>
      <div className="flex h-9 shrink-0 items-center gap-2 border-t bg-background px-2">
        {sheets.length > 1 ? (
          <ToggleGroup
            aria-label={gt("Sheets")}
            onValueChange={(next) => {
              const chosen = next[0];
              if (typeof chosen !== "string") return;
              onSheet(chosen);
              setExtraRows(0);
              setPicked(null);
            }}
            value={[sheet.name]}
          >
            {sheets.map((candidate) => (
              <Toggle key={candidate.name} value={candidate.name}>
                <span className="max-w-40 truncate" dir="auto">
                  {candidate.name}
                </span>
              </Toggle>
            ))}
          </ToggleGroup>
        ) : null}
        <span className="ms-auto text-muted-foreground text-xs tabular-nums" dir="ltr">
          {`${rows.length} / ${sheet.rowCount}`}
        </span>
        {rows.length < sheet.rows.length ? (
          <SharedTooltipTrigger
            label={moreLabel}
            render={
              <Button
                aria-label={moreLabel}
                onClick={() => setExtraRows(extraRows + ROWS_AT_A_TIME * 2)}
                size="icon-xs"
                variant="ghost"
              />
            }
          >
            <ChevronDownIcon />
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </div>
  );
}
