import type {
  DeidentifyAction,
  DeidentifyCellsTarget,
  DeidentifyFileStatus,
  DeidentifyItem,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyMode,
  DeidentifyPoint,
  DeidentifyPreview,
} from "@t3tools/contracts";
import { makeKnownValueMatcher, valueKey as formKey } from "@t3tools/shared/privacyKnownValues";

/** What the views of the studio share: where items are, and how a layer looks after a change. */

/** A rectangle on a page or picture, as shares of its width and height. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const share = (value: number): number => Math.min(1, Math.max(0, value));

/** The upright rectangle around an outline: a box is shown and dragged as one. */
export const boxOfPolygon = (polygon: ReadonlyArray<DeidentifyPoint>): Box => {
  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const left = share(Math.min(...xs));
  const top = share(Math.min(...ys));
  return {
    x: left,
    y: top,
    width: share(Math.max(...xs)) - left,
    height: share(Math.max(...ys)) - top,
  };
};

/** A rectangle from two corners in any order, kept on the page. */
export const boxBetween = (from: DeidentifyPoint, to: DeidentifyPoint): Box => {
  const left = share(Math.min(from.x, to.x));
  const top = share(Math.min(from.y, to.y));
  return {
    x: left,
    y: top,
    width: share(Math.max(from.x, to.x)) - left,
    height: share(Math.max(from.y, to.y)) - top,
  };
};

export const polygonOfBox = (box: Box): ReadonlyArray<DeidentifyPoint> => [
  { x: box.x, y: box.y },
  { x: box.x + box.width, y: box.y },
  { x: box.x + box.width, y: box.y + box.height },
  { x: box.x, y: box.y + box.height },
];

/** The box moved by a distance, never off the page. */
export const moveBox = (box: Box, dx: number, dy: number): Box => ({
  ...box,
  x: Math.min(1 - box.width, Math.max(0, box.x + dx)),
  y: Math.min(1 - box.height, Math.max(0, box.y + dy)),
});

export type BoxCorner = "nw" | "ne" | "sw" | "se";

/** The box with one corner dragged to a point; the opposite corner stays where it is. */
export const resizeBox = (box: Box, corner: BoxCorner, to: DeidentifyPoint): Box => {
  const anchor = {
    x: corner === "nw" || corner === "sw" ? box.x + box.width : box.x,
    y: corner === "nw" || corner === "ne" ? box.y + box.height : box.y,
  };
  return boxBetween(anchor, to);
};

/** Smaller than this either way and a drag was a click: no box is made. */
const MIN_BOX_SHARE = 0.008;

export const isBoxLargeEnough = (box: Box): boolean =>
  box.width >= MIN_BOX_SHARE && box.height >= MIN_BOX_SHARE;

/** An item shown before the server has answered: it cannot be changed until it has. */
export const LOCAL_ITEM_PREFIX = "local:";

export const isLocalItem = (item: DeidentifyItem): boolean => item.id.startsWith(LOCAL_ITEM_PREFIX);

/**
 * The layer as it will be once the server has made a change, for the changes whose outcome is
 * known here. The server's answer replaces it.
 */
export const applyChangeLocally = (
  layer: DeidentifyLayer,
  change: DeidentifyLayerChange,
): DeidentifyLayer => {
  switch (change.type) {
    case "setItemAction":
      return {
        ...layer,
        items: layer.items.map((item) =>
          item.id === change.id ? { ...item, action: change.action } : item,
        ),
      };
    case "moveItem":
      return {
        ...layer,
        items: layer.items.map((item) =>
          item.id === change.id && item.source === "manual"
            ? { ...item, target: change.target }
            : item,
        ),
      };
    case "removeItem":
      return {
        ...layer,
        items: layer.items.filter((item) => item.id !== change.id || item.source !== "manual"),
      };
    case "setValueAction":
      return {
        ...layer,
        items: layer.items.map((item) =>
          item.value === change.value ? { ...item, action: change.action } : item,
        ),
      };
    case "hideValue":
      // Where the words stand is for the server to say: its answer brings the items.
      return layer;
    case "setReviewState":
      return { ...layer, reviewState: change.state };
    case "setDefaultMode":
      return { ...layer, defaultMode: change.mode };
    case "addItem":
      // Shown at once under a name of its own; the server's answer brings the item it kept.
      return {
        ...layer,
        items: [
          ...layer.items,
          {
            id: `${LOCAL_ITEM_PREFIX}${layer.items.length}:${JSON.stringify(change.target)}`,
            source: "manual",
            action: change.action,
            kind: "OTHER",
            label: "",
            target: change.target,
          },
        ],
      };
  }
};

export interface TextSpan {
  readonly item: DeidentifyItem;
  readonly start: number;
  readonly end: number;
}

/**
 * The stretches of one text that items mark, in order and apart. Where two overlap, a person's
 * own item stands before a found one and a longer before a shorter, as in the copy.
 */
export const spansIn = (
  items: ReadonlyArray<DeidentifyItem>,
  length: number,
  stretchOf: (item: DeidentifyItem) => { readonly start: number; readonly end: number } | undefined,
): ReadonlyArray<TextSpan> => {
  const candidates = items.flatMap((item): ReadonlyArray<TextSpan> => {
    const stretch = stretchOf(item);
    return stretch !== undefined &&
      stretch.start >= 0 &&
      stretch.end <= length &&
      stretch.start < stretch.end
      ? [{ item, start: stretch.start, end: stretch.end }]
      : [];
  });
  const ranked = candidates.toSorted(
    (left, right) =>
      Number(right.item.source === "manual") - Number(left.item.source === "manual") ||
      right.end - right.start - (left.end - left.start),
  );
  const taken: Array<TextSpan> = [];
  for (const span of ranked) {
    if (taken.every((other) => span.end <= other.start || span.start >= other.end)) {
      taken.push(span);
    }
  }
  return taken.toSorted((left, right) => left.start - right.start);
};

export interface TextSegment {
  readonly start: number;
  readonly end: number;
  readonly item?: DeidentifyItem;
}

/** A text cut into the stretches items mark and the stretches between them. */
export const segmentsOf = (
  length: number,
  spans: ReadonlyArray<TextSpan>,
): ReadonlyArray<TextSegment> => {
  const segments: Array<TextSegment> = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) segments.push({ start: cursor, end: span.start });
    segments.push({ start: span.start, end: span.end, item: span.item });
    cursor = span.end;
  }
  if (cursor < length) segments.push({ start: cursor, end: length });
  return segments;
};

/**
 * The change that hides the words selected in `text` wherever they stand, or nothing where they
 * can only be hidden at the place itself: part of a word, more than a line, too few letters.
 */
export const hideEverywhere = (
  text: string,
  range: { readonly start: number; readonly end: number },
  action: DeidentifyAction,
): DeidentifyLayerChange | null => {
  const words = text.slice(range.start, range.end);
  const joined = (letter: string | undefined) => /[\p{L}\p{N}]/u.test(letter ?? "");
  if (action === "keep" || words.trim().length < 3 || /[\r\n]/u.test(words)) return null;
  if (words !== words.trim() || joined(text[range.start - 1]) || joined(text[range.end])) {
    return null;
  }
  return { type: "hideValue", phrase: words, action };
};

/** The stand-in the last copy wrote for a masked value, when there has been one. */
export const standInOf = (item: DeidentifyItem): string | undefined =>
  item.action === "mask" ? item.replacement : undefined;

/**
 * Two spellings with one key are one value, and get one stand-in when a copy is made. Kept
 * equal to the vault's `normalizeForVault`, which is where stand-ins are made.
 */
const valueKey = (value: string): string =>
  value
    .normalize("NFKC")
    .replace(/[\u064B-\u0652\u0670\u0640]/gu, "")
    .replace(/[\u0623\u0625\u0622]/gu, "\u0627")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

export interface StandInNumber {
  /** The kind the value was first found as: one value has one stand-in whatever it is found as. */
  readonly kind: string;
  readonly number: number;
}

/**
 * What tells a file's masked values apart before a copy has given each its stand-in: every
 * different value counted within its kind, in the order the file holds them. The same value has
 * the same number wherever it stands, as it will have the same stand-in.
 */
export const standInNumbersOf = (
  items: ReadonlyArray<DeidentifyItem>,
): ReadonlyMap<string, StandInNumber> => {
  const byValue = new Map<string, StandInNumber>();
  const perKind = new Map<string, number>();
  const numbers = new Map<string, StandInNumber>();
  for (const item of items) {
    if (item.action !== "mask" || item.source === "manual") continue;
    if (item.origin !== undefined && item.origin !== "value") continue;
    const key = valueKey(item.preview ?? "");
    if (key === "") continue;
    let numbered = byValue.get(key);
    if (numbered === undefined) {
      const number = (perKind.get(item.kind) ?? 0) + 1;
      perKind.set(item.kind, number);
      numbered = { kind: item.kind, number };
      byValue.set(key, numbered);
    }
    numbers.set(item.id, numbered);
  }
  return numbers;
};

/** A, B, …, Z, AA, AB: a column as a spreadsheet names it. */
export const columnLetter = (index: number): string => {
  let letters = "";
  for (let rest = index; rest >= 0; rest = Math.floor(rest / 26) - 1) {
    letters = String.fromCharCode(65 + (rest % 26)) + letters;
  }
  return letters;
};

export interface SheetMarks {
  readonly columns: ReadonlyMap<number, DeidentifyItem>;
  readonly rows: ReadonlyMap<number, DeidentifyItem>;
  /** Cells and ranges, each cell under `row:column`. */
  readonly cells: ReadonlyMap<string, DeidentifyItem>;
  /** Values found inside a cell's text, where the rest of the cell is left alone. */
  readonly stretches: ReadonlyMap<string, ReadonlyArray<DeidentifyItem>>;
}

const cellKey = (row: number, column: number): string => `${row}:${column}`;

const stronger = (current: DeidentifyItem | undefined, next: DeidentifyItem): DeidentifyItem =>
  current !== undefined && current.source === "manual" && next.source !== "manual" ? current : next;

/** What marks the cells of one sheet, within the rows and columns that are shown. */
export const sheetMarksOf = (
  items: ReadonlyArray<DeidentifyItem>,
  sheet: string,
  shown: { readonly rows: number; readonly columns: number },
): SheetMarks => {
  const columns = new Map<number, DeidentifyItem>();
  const rows = new Map<number, DeidentifyItem>();
  const cells = new Map<string, DeidentifyItem>();
  const stretches = new Map<string, Array<DeidentifyItem>>();
  for (const item of items) {
    const { target } = item;
    if (target.type !== "cells" || target.sheet !== sheet) continue;
    if (target.start !== undefined && target.end !== undefined) {
      const key = cellKey(target.startRow, target.startColumn);
      stretches.set(key, [...(stretches.get(key) ?? []), item]);
      continue;
    }
    if (target.scope === "column") {
      columns.set(target.startColumn, stronger(columns.get(target.startColumn), item));
      continue;
    }
    if (target.scope === "row") {
      rows.set(target.startRow, stronger(rows.get(target.startRow), item));
      continue;
    }
    const lastRow = Math.min(target.endRow ?? shown.rows - 1, shown.rows - 1);
    const lastColumn = Math.min(target.endColumn ?? shown.columns - 1, shown.columns - 1);
    for (let row = target.startRow; row <= lastRow; row += 1) {
      for (let column = target.startColumn; column <= lastColumn; column += 1) {
        const key = cellKey(row, column);
        cells.set(key, stronger(cells.get(key), item));
      }
    }
  }
  return { columns, rows, cells, stretches };
};

export const stretchesAt = (
  marks: SheetMarks,
  row: number,
  column: number,
): ReadonlyArray<DeidentifyItem> => marks.stretches.get(cellKey(row, column)) ?? [];

/**
 * The item that decides one cell. A cell's own mark comes first, then its row's, then its
 * column's; a column's mark starts under the header it was made from.
 */
export const markAt = (
  marks: SheetMarks,
  row: number,
  column: number,
): DeidentifyItem | undefined => {
  const own = marks.cells.get(cellKey(row, column));
  if (own !== undefined) return own;
  const ofRow = marks.rows.get(row);
  if (ofRow !== undefined) return ofRow;
  const ofColumn = marks.columns.get(column);
  return ofColumn !== undefined &&
    ofColumn.target.type === "cells" &&
    row >= ofColumn.target.startRow
    ? ofColumn
    : undefined;
};

export const columnTargetOf = (sheet: string, column: number): DeidentifyCellsTarget => ({
  type: "cells",
  sheet,
  scope: "column",
  startRow: 1,
  endRow: null,
  startColumn: column,
  endColumn: column,
});

export const rowTargetOf = (sheet: string, row: number): DeidentifyCellsTarget => ({
  type: "cells",
  sheet,
  scope: "row",
  startRow: row,
  endRow: row,
  startColumn: 0,
  endColumn: null,
});

export interface CellRange {
  readonly startRow: number;
  readonly endRow: number;
  readonly startColumn: number;
  readonly endColumn: number;
}

export const rangeBetween = (
  from: { readonly row: number; readonly column: number },
  to: { readonly row: number; readonly column: number },
): CellRange => ({
  startRow: Math.min(from.row, to.row),
  endRow: Math.max(from.row, to.row),
  startColumn: Math.min(from.column, to.column),
  endColumn: Math.max(from.column, to.column),
});

export const rangeTargetOf = (sheet: string, range: CellRange): DeidentifyCellsTarget => ({
  type: "cells",
  sheet,
  scope:
    range.startRow === range.endRow && range.startColumn === range.endColumn ? "cell" : "range",
  ...range,
});

export const isInRange = (range: CellRange | null, row: number, column: number): boolean =>
  range !== null &&
  row >= range.startRow &&
  row <= range.endRow &&
  column >= range.startColumn &&
  column <= range.endColumn;

/** A person's own marks that cover exactly these cells: what "clear" takes away. */
export const manualMarksOn = (
  items: ReadonlyArray<DeidentifyItem>,
  target: DeidentifyCellsTarget,
): ReadonlyArray<DeidentifyItem> =>
  items.filter(
    (item) =>
      item.source === "manual" &&
      item.target.type === "cells" &&
      item.target.sheet === target.sheet &&
      item.target.scope === target.scope &&
      item.target.startRow === target.startRow &&
      item.target.endRow === target.endRow &&
      item.target.startColumn === target.startColumn &&
      item.target.endColumn === target.endColumn,
  );

/** Where an item is, for grouping a list of them. */
export type ItemPlace =
  | { readonly type: "page"; readonly page: number }
  | { readonly type: "sheet"; readonly name: string }
  | { readonly type: "part"; readonly name: string }
  | { readonly type: "file" };

export const placeOf = (item: DeidentifyItem, pageCount: number): ItemPlace => {
  const { target } = item;
  switch (target.type) {
    case "region":
      return pageCount > 1 ? { type: "page", page: target.page } : { type: "file" };
    case "cells":
      return { type: "sheet", name: target.sheet };
    case "xml":
    case "media":
      return { type: "part", name: target.part };
    case "text":
      return { type: "file" };
  }
};

const placeKey = (place: ItemPlace): string =>
  place.type === "page"
    ? `page:${place.page}`
    : place.type === "file"
      ? "file"
      : `${place.type}:${place.name}`;

export interface ItemGroup {
  readonly key: string;
  readonly place: ItemPlace;
  readonly items: ReadonlyArray<DeidentifyItem>;
}

/** Items by where they are, in the order the file has them. */
export const groupItems = (
  items: ReadonlyArray<DeidentifyItem>,
  pageCount: number,
): ReadonlyArray<ItemGroup> => {
  const groups = new Map<string, { place: ItemPlace; items: Array<DeidentifyItem> }>();
  for (const item of items) {
    const place = placeOf(item, pageCount);
    const key = placeKey(place);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { place, items: [item] });
    else group.items.push(item);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, ...group }))
    .toSorted((left, right) =>
      left.place.type === "page" && right.place.type === "page"
        ? left.place.page - right.place.page
        : 0,
    );
};

/** The mentions of one value in a file: what a person decides about together. */
export interface ValueGroup {
  readonly key: string;
  /** What the items share, where one choice can decide them all. */
  readonly value: string | undefined;
  readonly items: ReadonlyArray<DeidentifyItem>;
  /** The action every mention has, or null where they differ. */
  readonly action: DeidentifyAction | null;
  /**
   * `keep`: sent as written because the person's list says the value is never hidden. `hide`:
   * on their list of what is hidden wherever it stands.
   */
  readonly rule: "hide" | "keep" | undefined;
}

/** Items by the value they mention, in the order the file first holds each value. */
export const valueGroups = (items: ReadonlyArray<DeidentifyItem>): ReadonlyArray<ValueGroup> => {
  const groups = new Map<string, Array<DeidentifyItem>>();
  for (const item of items) {
    const key = item.value === undefined ? `item:${item.id}` : `value:${item.value}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return [...groups].map(([key, group]) => {
    const [first] = group;
    const action = first?.action ?? null;
    return {
      key,
      value: first?.value,
      items: group,
      action: group.every((item) => item.action === action) ? action : null,
      rule: group.every((item) => item.rule === "keep" && item.action === "keep")
        ? "keep"
        : group.some((item) => item.rule === "hide")
          ? "hide"
          : undefined,
    };
  });
};

/** What a choice at one place became when it was made for every mention of the value. */
export interface WidenedChoice {
  /** The item the person chose at. */
  readonly id: string;
  readonly action: DeidentifyAction;
  readonly preview: string;
  /** How many places the value stands at. */
  readonly places: number;
  /** The other mentions as they were: what "only here" puts back. */
  readonly others: ReadonlyArray<{ readonly id: string; readonly action: DeidentifyAction }>;
}

/**
 * A choice made at one mention is a choice about its value: it is carried out at every place
 * the value stands. Answers with the changes to make, and what was widened so that the person
 * can take it back to the one place.
 */
export const widenToValues = (
  layer: DeidentifyLayer,
  changes: ReadonlyArray<DeidentifyLayerChange>,
): {
  readonly changes: ReadonlyArray<DeidentifyLayerChange>;
  readonly widened: ReadonlyArray<WidenedChoice>;
} => {
  const widened: Array<WidenedChoice> = [];
  const next = changes.map((change): DeidentifyLayerChange => {
    if (change.type !== "setItemAction") return change;
    const item = layer.items.find((candidate) => candidate.id === change.id);
    if (item?.value === undefined) return change;
    const mentions = layer.items.filter((candidate) => candidate.value === item.value);
    const others = mentions.filter((candidate) => candidate.id !== item.id);
    if (others.every((other) => other.action === change.action)) return change;
    widened.push({
      id: item.id,
      action: change.action,
      preview: item.preview ?? "",
      places: mentions.length,
      others: others.map((other) => ({ id: other.id, action: other.action })),
    });
    return { type: "setValueAction", value: item.value, action: change.action };
  });
  return { changes: next, widened };
};

/** The words a file's text is searched in, where the app holds the text: not a scanned page. */
export const searchableTexts = (preview: DeidentifyPreview): ReadonlyArray<string> | null => {
  switch (preview.type) {
    case "text":
      return [preview.text];
    case "office":
      return preview.parts.map((part) => part.text);
    case "sheets":
      return [
        ...preview.sheets.map((sheet) => sheet.rows.map((row) => row.cells.join("\n")).join("\n")),
        ...(preview.parts ?? []).map((part) => part.text),
      ];
    case "pages":
      return null;
  }
};

/** How many places words stand at in a file's text, in any spelling taken for the same words. */
export const placesOf = (texts: ReadonlyArray<string>, words: string): number => {
  const matcher = makeKnownValueMatcher([{ token: "words", surfaces: [words], pinned: true }]);
  if (matcher === null) return 0;
  return texts.reduce((count, text) => count + matcher.find(text).length, 0);
};

/** Words that start or join many names and name nobody alone. */
const NO_NAME_ALONE = new Set(
  [
    "the and for bin bint ibn abu abd mrs miss sheikh company bank group holding ministry",
    "university authority limited ltd llc inc corp",
    "بن بنت ابن ابو أبو عبد ال آل شركة مؤسسة بنك مصرف وزارة مجموعة جامعة هيئة السيد السيدة",
  ].flatMap((line) => line.split(" ")),
);

/** A form of a hidden value that stands on its own in the file and is not hidden. */
export interface OtherForm {
  readonly words: string;
  readonly places: number;
  /** What its value is hidden with: the form is offered the same. */
  readonly action: DeidentifyMode;
}

/**
 * The parts of hidden names that the file also writes alone, where nothing hides them: the
 * family name after a full name, a first name. They are offered, never hidden unasked: a part
 * of one name can be an ordinary word, or another person.
 */
export const otherFormsOf = (
  items: ReadonlyArray<DeidentifyItem>,
  texts: ReadonlyArray<string>,
  most = 6,
): ReadonlyArray<OtherForm> => {
  const known = new Set(items.flatMap((item) => (item.value === undefined ? [] : [item.value])));
  const candidates = new Map<string, { readonly words: string; readonly action: DeidentifyMode }>();
  for (const item of items) {
    if (item.action === "keep" || (item.kind !== "PERSON" && item.kind !== "ORG")) continue;
    const parts = (item.preview ?? "").split(/\s+/u);
    if (parts.length < 2) continue;
    for (const part of parts) {
      const words = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      const key = formKey(words);
      if (words.length < 3 || !/\p{L}/u.test(words) || NO_NAME_ALONE.has(key)) continue;
      if (known.has(key) || candidates.has(key)) continue;
      candidates.set(key, { words, action: item.action });
    }
  }
  if (candidates.size === 0) return [];
  const matcher = makeKnownValueMatcher(
    [...candidates].map(([key, candidate]) => ({ token: key, surfaces: [candidate.words] })),
  );
  if (matcher === null) return [];
  const counts = new Map<string, number>();
  const count = (text: string, by: number) => {
    for (const found of matcher.find(text)) {
      counts.set(found.token, (counts.get(found.token) ?? 0) + by);
    }
  };
  for (const text of texts) count(text, 1);
  // Inside a value that is marked, the part is already decided with it.
  for (const item of items) if (item.preview !== undefined) count(item.preview, -1);
  return [...candidates]
    .flatMap(([key, candidate]) => {
      const places = counts.get(key) ?? 0;
      return places > 0 ? [{ ...candidate, places }] : [];
    })
    .toSorted((left, right) => right.places - left.places)
    .slice(0, most);
};

/** How many places are sent as written because a list of the person's says so. */
export const listKeptCount = (items: ReadonlyArray<DeidentifyItem>): number =>
  items.filter((item) => item.rule === "keep" && item.action === "keep").length;

/** How many items the copy will hide. */
export const hiddenCount = (items: ReadonlyArray<DeidentifyItem>): number =>
  items.filter((item) => item.action !== "keep").length;

export type QueueFilter = "needsReview" | "changed" | "reviewed" | "all";

export const matchesFilter = (status: DeidentifyFileStatus, filter: QueueFilter): boolean => {
  switch (filter) {
    case "all":
      return true;
    case "needsReview":
      return status === "notScanned" || status === "unreviewed" || status === "stale";
    case "changed":
      return status === "stale";
    case "reviewed":
      return status === "reviewed" || status === "skipped";
  }
};

const SUPPORTED_ENDINGS: ReadonlyArray<string> = [
  ".txt",
  ".md",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".pdf",
  ".csv",
  ".xlsx",
  ".docx",
  ".pptx",
];

/** Whether a file of this name can be de-identified at all. */
export const canDeidentify = (name: string): boolean => {
  const lower = name.toLowerCase();
  return SUPPORTED_ENDINGS.some((ending) => lower.endsWith(ending));
};

export const ACTIONS: ReadonlyArray<DeidentifyAction> = ["mask", "redact", "keep"];
