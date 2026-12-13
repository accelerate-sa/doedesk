import * as Schema from "effect/Schema";

/**
 * De-identification of files, as the server and the clients speak of it. A file is never
 * changed: what was found in it and what a person decided are kept beside it as a layer, and a
 * copy is written from the two. `mask` puts a stand-in that can be turned back; `redact` removes
 * the value for good; `keep` leaves it as it is.
 */

export const DEIDENTIFY_ROUTE_PREFIX = "/api/privacy/deidentify";

/** What a copy shows where a value was redacted. Written into files, so it is never translated. */
export const DEIDENTIFY_REDACTED_LABEL = "[REDACTED]";

export const DeidentifyAction = Schema.Literals(["mask", "redact", "keep"]);
export type DeidentifyAction = typeof DeidentifyAction.Type;

export const DeidentifyMode = Schema.Literals(["mask", "redact"]);
export type DeidentifyMode = typeof DeidentifyMode.Type;

export const DeidentifyReviewState = Schema.Literals([
  "unreviewed",
  "reviewed",
  "stale",
  "skipped",
]);
export type DeidentifyReviewState = typeof DeidentifyReviewState.Type;

/** A file's place in the review of a folder. `notScanned`: nothing has looked at it yet. */
export const DeidentifyFileStatus = Schema.Literals([
  "unreviewed",
  "reviewed",
  "stale",
  "skipped",
  "notScanned",
]);
export type DeidentifyFileStatus = typeof DeidentifyFileStatus.Type;

export const DeidentifyFamily = Schema.Literals([
  "text",
  "image",
  "pdf",
  "csv",
  "xlsx",
  "docx",
  "pptx",
]);
export type DeidentifyFamily = typeof DeidentifyFamily.Type;

/** A point of a page or picture, as shares of its width and height: 0 to 1 each way. */
const DeidentifyPoint = Schema.Struct({ x: Schema.Number, y: Schema.Number });
export type DeidentifyPoint = typeof DeidentifyPoint.Type;

const TextTarget = Schema.Struct({
  type: Schema.Literal("text"),
  start: Schema.Number,
  end: Schema.Number,
});

const RegionTarget = Schema.Struct({
  type: Schema.Literal("region"),
  page: Schema.Number,
  polygon: Schema.Array(DeidentifyPoint),
});

const CellsTarget = Schema.Struct({
  type: Schema.Literal("cells"),
  sheet: Schema.String,
  scope: Schema.Literals(["cell", "range", "row", "column"]),
  startRow: Schema.Number,
  endRow: Schema.NullOr(Schema.Number),
  startColumn: Schema.Number,
  endColumn: Schema.NullOr(Schema.Number),
  start: Schema.optional(Schema.Number),
  end: Schema.optional(Schema.Number),
});
export type DeidentifyCellsTarget = typeof CellsTarget.Type;

const XmlTarget = Schema.Struct({
  type: Schema.Literal("xml"),
  part: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
});

const MediaTarget = Schema.Struct({
  type: Schema.Literal("media"),
  part: Schema.String,
  polygon: Schema.Array(DeidentifyPoint),
});

export const DeidentifyTarget = Schema.Union([
  TextTarget,
  RegionTarget,
  CellsTarget,
  XmlTarget,
  MediaTarget,
]);
export type DeidentifyTarget = typeof DeidentifyTarget.Type;

export const DeidentifyItem = Schema.Struct({
  id: Schema.String,
  /** `auto`: found. `manual`: added by a person. */
  source: Schema.Literals(["auto", "manual"]),
  action: DeidentifyAction,
  kind: Schema.String,
  label: Schema.String,
  /** The value itself. It is shown to the person at this computer and goes nowhere else. */
  preview: Schema.optional(Schema.String),
  /** What stood in its place the last time a copy was made. */
  replacement: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.Literals(["value", "unreadable", "ink", "code"])),
  /**
   * What a QR code or barcode holds, for the app to say in its own language; `label` says it in
   * English. `holds` is a word of the server's (`CodeHolds`): one the app does not know is said
   * as `label`.
   */
  code: Schema.optional(
    Schema.Struct({
      symbology: Schema.Literals(["qr", "barcode"]),
      holds: Schema.String,
      kinds: Schema.optional(Schema.Array(Schema.String)),
      host: Schema.optional(Schema.String),
    }),
  ),
  /**
   * What the value is, whatever its spelling at this place: items with the same `value` are
   * mentions of one value, and one choice can decide them all (`setValueAction`).
   */
  value: Schema.optional(Schema.String),
  /**
   * Set where one of the person's own lists decides the item: `keep` for a value they said is
   * never hidden, `hide` for one they asked to be hidden wherever it stands.
   */
  rule: Schema.optional(Schema.Literals(["hide", "keep"])),
  target: DeidentifyTarget,
});
export type DeidentifyItem = typeof DeidentifyItem.Type;

export const DeidentifyLayer = Schema.Struct({
  family: DeidentifyFamily,
  defaultMode: DeidentifyMode,
  reviewState: DeidentifyReviewState,
  items: Schema.Array(DeidentifyItem),
  /** True when some of the file could not be checked and is hidden until a person looks. */
  unchecked: Schema.Boolean,
  /** Safe failure detail from the reading service when `unchecked` is true (never document text). */
  uncheckedReason: Schema.optional(Schema.String),
  /**
   * True when photos and non-text marks the reader did not read as text are covered in this file.
   * Optional for an older server or non-visual file.
   */
  coverUnreadMarks: Schema.optional(Schema.Boolean),
  /** Changes when the file's content does: a picture of the file itself is cached by this. */
  fileRevision: Schema.String,
  /** Changes with every change to the layer: a picture drawn from it is cached by this. */
  revision: Schema.String,
});
export type DeidentifyLayer = typeof DeidentifyLayer.Type;

/**
 * Which file. `workspace`: a file of a project, by its path from the project's folder.
 * `attachment`: a file a chat already uploaded. `staged`: bytes sent ahead for review.
 */
export const DeidentifyFileRef = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    projectId: Schema.String,
    path: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("attachment"),
    projectId: Schema.optional(Schema.String),
    attachmentId: Schema.String,
    name: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("staged"),
    projectId: Schema.optional(Schema.String),
    stagedId: Schema.String,
    name: Schema.optional(Schema.String),
  }),
]);
export type DeidentifyFileRef = typeof DeidentifyFileRef.Type;

const PictureUrls = Schema.Struct({ original: Schema.String, deidentified: Schema.String });

const PagePreview = Schema.Struct({
  index: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  urls: PictureUrls,
});
export type DeidentifyPagePreview = typeof PagePreview.Type;

/** A stretch of a part's text: where it starts and where it ends. */
const OfficeTextRef = Schema.Tuple([Schema.Number, Schema.Number]);
export type DeidentifyOfficeTextRef = typeof OfficeTextRef.Type;

/**
 * A chart, from the values the file keeps of the cells it was drawn from. Every word on it is a
 * stretch of the chart part's text, so it is marked on the chart as it is anywhere else.
 */
const OfficeChart = Schema.Struct({
  /** The chart's part: what its stretches count into. */
  part: Schema.String,
  /** The chart's kind as the file names it: `barChart`, `scatterChart`. */
  name: Schema.String,
  /** How it is drawn: on axes, as a circle, or (`other`) as a box that says what it is. */
  kind: Schema.Literals(["bar", "pie", "other"]),
  horizontal: Schema.optional(Schema.Boolean),
  stacked: Schema.optional(Schema.Literals(["stacked", "percent"])),
  /** A doughnut's hole, as a share of its radius. */
  hole: Schema.optional(Schema.Number),
  /** Categories run from the far edge: a chart of a right-to-left document. */
  reversed: Schema.optional(Schema.Boolean),
  title: Schema.Array(OfficeTextRef),
  categoryTitle: Schema.Array(OfficeTextRef),
  valueTitle: Schema.Array(OfficeTextRef),
  legend: Schema.optional(Schema.Literals(["top", "bottom", "left", "right"])),
  categories: Schema.Array(Schema.NullOr(OfficeTextRef)),
  series: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(OfficeTextRef),
      /** Drawn as a line over the bars, or as one of the lines of a line chart. */
      line: Schema.optional(Schema.Boolean),
      color: Schema.String,
      /** A colour for each point: every slice of a pie, a bar the file colours on its own. */
      colors: Schema.optional(Schema.Array(Schema.String)),
      values: Schema.Array(Schema.NullOr(Schema.Number)),
      /** Each value as the file writes it, where the chart shows its values. */
      labels: Schema.optional(Schema.Array(Schema.NullOr(OfficeTextRef))),
    }),
  ),
});
export type DeidentifyOfficeChart = typeof OfficeChart.Type;

const SheetCellStyle = Schema.Struct({
  bold: Schema.optional(Schema.Boolean),
  italic: Schema.optional(Schema.Boolean),
  color: Schema.optional(Schema.String),
  fill: Schema.optional(Schema.String),
  align: Schema.optional(Schema.Literals(["left", "center", "right"])),
});
export type DeidentifySheetCellStyle = typeof SheetCellStyle.Type;

/** How a sheet looks beside what its cells hold. Only a workbook has one; a .csv file does not. */
const SheetLook = Schema.Struct({
  rtl: Schema.Boolean,
  /** A column's width in characters, by its index. Null where the sheet states none. */
  widths: Schema.Array(Schema.NullOr(Schema.Number)),
  merges: Schema.Array(
    Schema.Struct({
      row: Schema.Number,
      column: Schema.Number,
      rows: Schema.Number,
      columns: Schema.Number,
    }),
  ),
  /** Number 0 is a plain cell. */
  styles: Schema.Array(SheetCellStyle),
});

const SheetPreview = Schema.Struct({
  name: Schema.String,
  columnCount: Schema.Number,
  rows: Schema.Array(
    Schema.Struct({
      index: Schema.Number,
      cells: Schema.Array(Schema.String),
      /** Each cell's style, by its number in the sheet's `look.styles`. */
      styles: Schema.optional(Schema.Array(Schema.Number)),
      /**
       * A cell's value as its number format writes it (a date, an amount), where that differs
       * from the value. It is only shown: items count into `cells`.
       */
      shown: Schema.optional(Schema.Array(Schema.NullOr(Schema.String))),
    }),
  ),
  /** Rows the sheet has in all; more than `rows` holds when the sheet is long. */
  rowCount: Schema.Number,
  look: Schema.optional(SheetLook),
  /** The charts drawn on the sheet. */
  charts: Schema.optional(Schema.Array(OfficeChart)),
});
export type DeidentifySheetPreview = typeof SheetPreview.Type;

const OfficePartPreview = Schema.Struct({
  /** The part's name in the file: what an item's target names. */
  name: Schema.String,
  /** What kind of part it is, and its number where there are several. */
  role: Schema.Literals([
    "body",
    "header",
    "footer",
    "footnotes",
    "endnotes",
    "comments",
    "slide",
    "notes",
    "master",
    "layout",
    "chart",
    "diagram",
    /** The workbook a chart was drawn from, or what a workbook holds beside its cells. */
    "workbook",
    "sheet",
    /** What the file says of itself: who wrote it, for whom. */
    "properties",
    "other",
  ]),
  number: Schema.Number,
  text: Schema.String,
});
export type DeidentifyOfficePart = typeof OfficePartPreview.Type;

const OfficeMediaPreview = Schema.Struct({
  part: Schema.String,
  name: Schema.String,
  /** Null for a drawing that cannot be opened as a picture. */
  size: Schema.NullOr(Schema.Struct({ width: Schema.Number, height: Schema.Number })),
  urls: PictureUrls,
});
export type DeidentifyOfficeMedia = typeof OfficeMediaPreview.Type;

/**
 * How a Word or PowerPoint file looks, for showing it as pages and slides. A stretch of text is
 * named by where it stands in its part's `text`, the count an item's target uses, so a mark is
 * drawn on exactly the characters a copy replaces. Lengths are in points; colours are `#rrggbb`
 * or `#rrggbbaa`.
 */
const OfficeTextStyle = Schema.Struct({
  font: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
  bold: Schema.optional(Schema.Boolean),
  italic: Schema.optional(Schema.Boolean),
  underline: Schema.optional(Schema.Boolean),
  strike: Schema.optional(Schema.Boolean),
  color: Schema.optional(Schema.String),
  highlight: Schema.optional(Schema.String),
  position: Schema.optional(Schema.Literals(["super", "sub"])),
  caps: Schema.optional(Schema.Boolean),
});
export type DeidentifyOfficeTextStyle = typeof OfficeTextStyle.Type;

const OfficePictureLabel = Schema.Literals(["chart", "diagram", "object"]);

const OfficeInline = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("text"),
    start: Schema.Number,
    end: Schema.Number,
    style: Schema.Number,
    /**
     * Text the file holds and its program does not show: a field's code, a second copy kept for
     * older programs, hidden text. It is drawn only where something in it is marked.
     */
    quiet: Schema.optional(Schema.Literals(["code", "copy", "hidden"])),
    /** Deleted with changes tracked: still in the file. */
    deleted: Schema.optional(Schema.Boolean),
  }),
  /** Text that is not in this part: a list's number, what a slide takes from its layout. */
  Schema.Struct({ type: Schema.Literal("static"), text: Schema.String, style: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("break") }),
  Schema.Struct({ type: Schema.Literal("tab") }),
  Schema.Struct({
    type: Schema.Literal("picture"),
    /** The embedded picture's part. Null for one that is drawn as a labelled box. */
    media: Schema.NullOr(Schema.String),
    width: Schema.Number,
    height: Schema.Number,
    label: Schema.optional(OfficePictureLabel),
  }),
  Schema.Struct({
    type: Schema.Literal("chart"),
    width: Schema.Number,
    height: Schema.Number,
    chart: OfficeChart,
  }),
]);
export type DeidentifyOfficeInline = typeof OfficeInline.Type;

const OfficeBorder = Schema.Struct({
  width: Schema.Number,
  color: Schema.String,
  style: Schema.optional(Schema.Literals(["dashed", "dotted", "double"])),
});
export type DeidentifyOfficeBorder = typeof OfficeBorder.Type;

/** The edges of a box. `start` is the left edge of left-to-right content. */
const OfficeEdges = Schema.Struct({
  top: Schema.optional(OfficeBorder),
  bottom: Schema.optional(OfficeBorder),
  start: Schema.optional(OfficeBorder),
  end: Schema.optional(OfficeBorder),
});
export type DeidentifyOfficeEdges = typeof OfficeEdges.Type;

const OfficeParagraph = Schema.Struct({
  type: Schema.Literal("paragraph"),
  align: Schema.optional(Schema.Literals(["start", "center", "end", "justify", "left", "right"])),
  rtl: Schema.optional(Schema.Boolean),
  indent: Schema.optional(
    Schema.Struct({ start: Schema.Number, end: Schema.Number, first: Schema.Number }),
  ),
  before: Schema.optional(Schema.Number),
  after: Schema.optional(Schema.Number),
  /** Line height as a multiple of the text's size. */
  line: Schema.optional(Schema.Number),
  lineExact: Schema.optional(Schema.Number),
  marker: Schema.optional(Schema.Struct({ text: Schema.String, style: Schema.Number })),
  fill: Schema.optional(Schema.String),
  borders: Schema.optional(OfficeEdges),
  /** Tabs push what follows to the middle and the far edge: a letterhead's "name ... page". */
  spread: Schema.optional(Schema.Boolean),
  /** The style an empty paragraph is as tall as. */
  style: Schema.Number,
  inlines: Schema.Array(OfficeInline),
});
export type DeidentifyOfficeParagraph = typeof OfficeParagraph.Type;

export interface DeidentifyOfficeCell {
  readonly span?: number | undefined;
  readonly rowSpan?: number | undefined;
  readonly fill?: string | undefined;
  readonly borders?: DeidentifyOfficeEdges | undefined;
  readonly valign?: "middle" | "bottom" | undefined;
  /** Top, end, bottom, start. */
  readonly padding?: readonly [number, number, number, number] | undefined;
  readonly blocks: ReadonlyArray<DeidentifyOfficeBlock>;
}

export interface DeidentifyOfficeTable {
  readonly type: "table";
  readonly rtl?: boolean | undefined;
  readonly align?: "center" | "end" | undefined;
  readonly indent?: number | undefined;
  readonly columns: ReadonlyArray<number>;
  readonly rows: ReadonlyArray<{
    readonly height?: number | undefined;
    readonly cells: ReadonlyArray<DeidentifyOfficeCell>;
  }>;
}

/** A text box: text in a frame of its own, set in the flow where it is anchored. */
export interface DeidentifyOfficeBox {
  readonly type: "box";
  /** The part its text counts into, where that is not the part it is drawn in: a diagram's. */
  readonly part?: string | undefined;
  readonly width?: number | undefined;
  readonly fill?: string | undefined;
  readonly border?: DeidentifyOfficeBorder | undefined;
  readonly blocks: ReadonlyArray<DeidentifyOfficeBlock>;
}

export type DeidentifyOfficeBlock =
  | DeidentifyOfficeParagraph
  | DeidentifyOfficeTable
  | DeidentifyOfficeBox;

const OfficeBlock: Schema.Codec<DeidentifyOfficeBlock> = Schema.suspend(() =>
  Schema.Union([OfficeParagraph, OfficeTable, OfficeBox]),
);

const OfficeTable: Schema.Codec<DeidentifyOfficeTable> = Schema.Struct({
  type: Schema.Literal("table"),
  rtl: Schema.optional(Schema.Boolean),
  align: Schema.optional(Schema.Literals(["center", "end"])),
  indent: Schema.optional(Schema.Number),
  columns: Schema.Array(Schema.Number),
  rows: Schema.Array(
    Schema.Struct({
      height: Schema.optional(Schema.Number),
      cells: Schema.Array(
        Schema.Struct({
          span: Schema.optional(Schema.Number),
          rowSpan: Schema.optional(Schema.Number),
          fill: Schema.optional(Schema.String),
          borders: Schema.optional(OfficeEdges),
          valign: Schema.optional(Schema.Literals(["middle", "bottom"])),
          padding: Schema.optional(
            Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
          ),
          blocks: Schema.Array(OfficeBlock),
        }),
      ),
    }),
  ),
});

const OfficeBox: Schema.Codec<DeidentifyOfficeBox> = Schema.Struct({
  type: Schema.Literal("box"),
  part: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Number),
  fill: Schema.optional(Schema.String),
  border: Schema.optional(OfficeBorder),
  blocks: Schema.Array(OfficeBlock),
});

/** Text of another part set on a page: a footnote, an endnote, a comment. */
const OfficeNote = Schema.Struct({
  part: Schema.String,
  kind: Schema.Literals(["footnote", "endnote", "comment"]),
  mark: Schema.String,
  blocks: Schema.Array(OfficeBlock),
});
export type DeidentifyOfficeNote = typeof OfficeNote.Type;

const OfficePage = Schema.Struct({
  index: Schema.Number,
  part: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  margin: Schema.Struct({
    top: Schema.Number,
    end: Schema.Number,
    bottom: Schema.Number,
    start: Schema.Number,
    header: Schema.Number,
    footer: Schema.Number,
  }),
  /** The parts drawn at the page's head and foot. Their blocks are asked for by name. */
  header: Schema.NullOr(Schema.String),
  footer: Schema.NullOr(Schema.String),
  blocks: Schema.Array(OfficeBlock),
  notes: Schema.Array(OfficeNote),
});
export type DeidentifyOfficePage = typeof OfficePage.Type;

const OfficeFill = Schema.Union([
  Schema.Struct({ type: Schema.Literal("solid"), color: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("gradient"),
    /** Degrees clockwise from left-to-right. */
    angle: Schema.Number,
    stops: Schema.Array(Schema.Struct({ at: Schema.Number, color: Schema.String })),
  }),
  Schema.Struct({ type: Schema.Literal("picture"), media: Schema.String }),
]);
export type DeidentifyOfficeFill = typeof OfficeFill.Type;

const OfficeShape = Schema.Struct({
  /** The part its text counts into, where that is not the slide's: its master, a diagram. */
  part: Schema.optional(Schema.String),
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  rotation: Schema.optional(Schema.Number),
  flipH: Schema.optional(Schema.Boolean),
  flipV: Schema.optional(Schema.Boolean),
  geometry: Schema.optional(
    Schema.Literals(["ellipse", "roundRect", "line", "triangle", "diamond"]),
  ),
  fill: Schema.optional(OfficeFill),
  line: Schema.optional(OfficeBorder),
  text: Schema.optional(
    Schema.Struct({
      anchor: Schema.Literals(["top", "middle", "bottom"]),
      /** Start, top, end, bottom. */
      insets: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
      wrap: Schema.Boolean,
      blocks: Schema.Array(OfficeParagraph),
    }),
  ),
  picture: Schema.optional(
    Schema.Struct({
      media: Schema.NullOr(Schema.String),
      label: Schema.optional(OfficePictureLabel),
    }),
  ),
  table: Schema.optional(OfficeTable),
  chart: Schema.optional(OfficeChart),
});
export type DeidentifyOfficeShape = typeof OfficeShape.Type;

const OfficeSlide = Schema.Struct({
  part: Schema.String,
  background: Schema.NullOr(OfficeFill),
  shapes: Schema.Array(OfficeShape),
  /** Text of the slide's part that no shape draws. It is shown under the slide where marked. */
  unseen: Schema.Array(OfficeParagraph),
  /**
   * The other parts the slide is drawn from: its layout and master, its charts and diagrams.
   * What is marked in one of them and drawn nowhere is shown under the slide.
   */
  drawnFrom: Schema.Array(Schema.String),
  notes: Schema.NullOr(
    Schema.Struct({ part: Schema.String, blocks: Schema.Array(OfficeParagraph) }),
  ),
});
export type DeidentifyOfficeSlide = typeof OfficeSlide.Type;

/** A file's shape before any of it is drawn: how many pages or slides, and how large. */
const OfficeOutline = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("pages"),
    pages: Schema.Array(
      Schema.Struct({
        width: Schema.Number,
        height: Schema.Number,
        /** The stretches of each part's text the page shows: what brings an item's page up. */
        places: Schema.Array(
          Schema.Struct({ part: Schema.String, start: Schema.Number, end: Schema.Number }),
        ),
      }),
    ),
    /** Parts with text that no page shows. They are listed after the last one. */
    loose: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("slides"),
    width: Schema.Number,
    height: Schema.Number,
    /** In the order they are shown. */
    slides: Schema.Array(
      Schema.Struct({ part: Schema.String, notes: Schema.NullOr(Schema.String) }),
    ),
    loose: Schema.Array(Schema.String),
  }),
]);
export type DeidentifyOfficeOutline = typeof OfficeOutline.Type;

/** A piece of a file's layout: some of its pages, a header or footer, or one slide. */
export const DeidentifyOfficeLayoutWant = Schema.Union([
  Schema.Struct({ type: Schema.Literal("pages"), from: Schema.Number, count: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("part"), part: Schema.String }),
]);
export type DeidentifyOfficeLayoutWant = typeof DeidentifyOfficeLayoutWant.Type;

export const DeidentifyOfficeLayoutRequest = Schema.Struct({
  file: DeidentifyFileRef,
  want: DeidentifyOfficeLayoutWant,
});
export type DeidentifyOfficeLayoutRequest = typeof DeidentifyOfficeLayoutRequest.Type;

export const DeidentifyOfficeLayoutPiece = Schema.Struct({
  ok: Schema.Literal(true),
  /** The styles `style` numbers name, in this piece. */
  styles: Schema.Array(OfficeTextStyle),
  content: Schema.Union([
    Schema.Struct({ type: Schema.Literal("pages"), pages: Schema.Array(OfficePage) }),
    Schema.Struct({
      type: Schema.Literal("blocks"),
      part: Schema.String,
      blocks: Schema.Array(OfficeBlock),
    }),
    Schema.Struct({ type: Schema.Literal("slide"), slide: OfficeSlide }),
  ]),
});
export type DeidentifyOfficeLayoutPiece = typeof DeidentifyOfficeLayoutPiece.Type;

export const DeidentifyPreview = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("pages"), pages: Schema.Array(PagePreview) }),
  Schema.Struct({
    type: Schema.Literal("sheets"),
    sheets: Schema.Array(SheetPreview),
    /** What a workbook holds beside its cells, as text: a chart, a comment, its sheets' names. */
    parts: Schema.optional(Schema.Array(OfficePartPreview)),
  }),
  Schema.Struct({
    type: Schema.Literal("office"),
    parts: Schema.Array(OfficePartPreview),
    media: Schema.Array(OfficeMediaPreview),
    /** Left out for a file whose layout could not be read: it is shown as its text. */
    outline: Schema.optional(OfficeOutline),
  }),
]);
export type DeidentifyPreview = typeof DeidentifyPreview.Type;

/** Why a file could not be opened for de-identification. */
export const DeidentifyFailureReason = Schema.Literals([
  "unsupported",
  "missing",
  "tooLarge",
  "unreadable",
  "unavailable",
  "invalid",
]);
export type DeidentifyFailureReason = typeof DeidentifyFailureReason.Type;

export const DeidentifyFailure = Schema.Struct({
  ok: Schema.Literal(false),
  reason: DeidentifyFailureReason,
});
export type DeidentifyFailure = typeof DeidentifyFailure.Type;

export const DeidentifyOfficeLayoutResult = Schema.Union([
  DeidentifyOfficeLayoutPiece,
  DeidentifyFailure,
]);
export type DeidentifyOfficeLayoutResult = typeof DeidentifyOfficeLayoutResult.Type;

export const DeidentifyInspectRequest = Schema.Struct({
  file: DeidentifyFileRef,
  /** Looks again even when the file is as it was, and asks for a new review. */
  rescan: Schema.optional(Schema.Boolean),
});
export type DeidentifyInspectRequest = typeof DeidentifyInspectRequest.Type;

export const DeidentifyInspection = Schema.Struct({
  ok: Schema.Literal(true),
  name: Schema.String,
  /** False where the file's place cannot be shown: a file that is not in a folder of the person's. */
  canReveal: Schema.Boolean,
  layer: DeidentifyLayer,
  preview: DeidentifyPreview,
});
export type DeidentifyInspection = typeof DeidentifyInspection.Type;

export const DeidentifyInspectResult = Schema.Union([DeidentifyInspection, DeidentifyFailure]);
export type DeidentifyInspectResult = typeof DeidentifyInspectResult.Type;

/**
 * What was found in a file, without the file's content as it is drawn: for a device that
 * reviews the values by name and does not show the document, such as a phone.
 */
export const DeidentifyFoundResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String, layer: DeidentifyLayer }),
  DeidentifyFailure,
]);
export type DeidentifyFoundResult = typeof DeidentifyFoundResult.Type;

export const DeidentifyWorkspaceRequest = Schema.Struct({ projectId: Schema.String });
export type DeidentifyWorkspaceRequest = typeof DeidentifyWorkspaceRequest.Type;

/** A word or a few words a person names, to hide or to stop hiding wherever they stand. */
const DeidentifyPhrase = Schema.String.check(Schema.isMaxLength(200));

export const DeidentifyLayerChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("setDefaultMode"), mode: DeidentifyMode }),
  /** One choice for every mention of a value in the file: the items that share its `value`. */
  Schema.Struct({
    type: Schema.Literal("setValueAction"),
    value: Schema.String,
    action: DeidentifyAction,
  }),
  /**
   * Hides words wherever they stand, found by a detector or not: in this file now, and in every
   * file and message from now on. The words go to the vault on this computer as the person's own.
   */
  Schema.Struct({
    type: Schema.Literal("hideValue"),
    phrase: DeidentifyPhrase,
    action: DeidentifyMode,
  }),
  Schema.Struct({
    type: Schema.Literal("setItemAction"),
    id: Schema.String,
    action: DeidentifyAction,
  }),
  Schema.Struct({
    type: Schema.Literal("addItem"),
    target: DeidentifyTarget,
    action: DeidentifyAction,
  }),
  /** The same item at a new place: a box that was moved or resized. */
  Schema.Struct({
    type: Schema.Literal("moveItem"),
    id: Schema.String,
    target: DeidentifyTarget,
  }),
  Schema.Struct({ type: Schema.Literal("removeItem"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("setCoverUnreadMarks"), on: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literal("setReviewState"),
    state: Schema.Literals(["reviewed", "unreviewed", "skipped"]),
  }),
]);
export type DeidentifyLayerChange = typeof DeidentifyLayerChange.Type;

export const DeidentifyUpdateRequest = Schema.Struct({
  file: DeidentifyFileRef,
  changes: Schema.Array(DeidentifyLayerChange),
});
export type DeidentifyUpdateRequest = typeof DeidentifyUpdateRequest.Type;

export const DeidentifyUpdateResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), layer: DeidentifyLayer }),
  DeidentifyFailure,
]);
export type DeidentifyUpdateResult = typeof DeidentifyUpdateResult.Type;

export const DeidentifyFileRequest = Schema.Struct({ file: DeidentifyFileRef });
export type DeidentifyFileRequest = typeof DeidentifyFileRequest.Type;

/** An additive policy. "keep" only applies to ordinary dates and ages, never to DOB or IDs. */
export const DeidentifyProtection = Schema.Struct({
  dates: Schema.Literals(["keep", "hide", "relative"]),
  ages: Schema.Literals(["keep", "hide", "bands"]),
  places: Schema.Boolean,
  roles: Schema.Boolean,
  salaries: Schema.Boolean,
  amounts: Schema.Boolean,
  terms: Schema.Array(Schema.String.check(Schema.isPattern(/^\S[^\r\n]{1,198}\S$/u))).check(
    Schema.isMaxLength(100),
  ),
});
export type DeidentifyProtection = typeof DeidentifyProtection.Type;

export const GENERAL_PROTECTION: DeidentifyProtection = {
  dates: "keep",
  ages: "keep",
  places: false,
  roles: false,
  salaries: false,
  amounts: false,
  terms: [],
};
export const EXTRA_PROTECTION: DeidentifyProtection = {
  dates: "hide",
  ages: "hide",
  places: true,
  roles: true,
  salaries: true,
  amounts: false,
  terms: [],
};
export const protectionPreset = (choice: DeidentifyProtection): "general" | "extra" | "custom" => {
  const same = (preset: DeidentifyProtection) =>
    choice.dates === preset.dates &&
    choice.ages === preset.ages &&
    choice.places === preset.places &&
    choice.roles === preset.roles &&
    choice.salaries === preset.salaries &&
    choice.amounts === preset.amounts;
  return same(GENERAL_PROTECTION) ? "general" : same(EXTRA_PROTECTION) ? "extra" : "custom";
};

export const DeidentifyPolicy = Schema.Struct({
  protection: Schema.optional(DeidentifyProtection),
  defaultMode: DeidentifyMode,
  requireReviewBeforeAi: Schema.Boolean,
  alwaysReviewBeforeSend: Schema.Boolean,
});
export type DeidentifyPolicy = typeof DeidentifyPolicy.Type;

export const DeidentifyPolicyRequest = Schema.Struct({
  projectId: Schema.String,
  /** Left out to read the policy as it stands. */
  policy: Schema.optional(
    Schema.Struct({
      protection: Schema.optional(DeidentifyProtection),
      defaultMode: Schema.optional(DeidentifyMode),
      requireReviewBeforeAi: Schema.optional(Schema.Boolean),
      alwaysReviewBeforeSend: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type DeidentifyPolicyRequest = typeof DeidentifyPolicyRequest.Type;

/** Why words cannot be put on a list of the person's. */
export const DeidentifyRuleRefusal = Schema.Literals([
  /** Fewer than three characters, or no letter at all: it would match too much. */
  "tooShort",
  /** An ID, IBAN, phone number, email or the like: a detail of that form is always hidden. */
  "fixedFormat",
  /** A value of a sealed file. */
  "sealed",
  /** Privacy is not set up or not running. */
  "unavailable",
  /** The folder is not known. */
  "missing",
]);
export type DeidentifyRuleRefusal = typeof DeidentifyRuleRefusal.Type;

/**
 * The words that are never hidden in one folder: sent as written in its files and in the
 * messages of its chats, and nowhere else. Left out `change` reads the list. `neverHide` adds
 * words; `hideAgain` takes them off. The list of this whole computer is the vault's
 * (`PrivacyVaultRequest`), which asks for the right to change settings.
 */
export const DeidentifyRulesRequest = Schema.Struct({
  projectId: Schema.String,
  change: Schema.optional(
    Schema.Struct({
      type: Schema.Literals(["neverHide", "hideAgain"]),
      phrase: DeidentifyPhrase,
    }),
  ),
});
export type DeidentifyRulesRequest = typeof DeidentifyRulesRequest.Type;

export const DeidentifyRulesResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), neverHide: Schema.Array(Schema.String) }),
  Schema.Struct({ ok: Schema.Literal(false), reason: DeidentifyRuleRefusal }),
]);
export type DeidentifyRulesResult = typeof DeidentifyRulesResult.Type;

export const DeidentifyWorkspaceFile = Schema.Struct({
  /** From the project's folder, with `/` between its parts. */
  path: Schema.String,
  family: DeidentifyFamily,
  status: DeidentifyFileStatus,
  itemCount: Schema.Number,
  /** How many places are sent as written because a list of the person's says so. */
  listKept: Schema.optional(Schema.Number),
  defaultMode: Schema.NullOr(DeidentifyMode),
});
export type DeidentifyWorkspaceFile = typeof DeidentifyWorkspaceFile.Type;

export const DeidentifyWorkspace = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    policy: DeidentifyPolicy,
    files: Schema.Array(DeidentifyWorkspaceFile),
    /** True when the folder holds more files than are listed. */
    truncated: Schema.Boolean,
  }),
  DeidentifyFailure,
]);
export type DeidentifyWorkspace = typeof DeidentifyWorkspace.Type;

export const DeidentifyScanRequest = Schema.Struct({
  projectId: Schema.String,
  /** Left out to look at every file that has not been reviewed. */
  paths: Schema.optional(Schema.Array(Schema.String)),
});
export type DeidentifyScanRequest = typeof DeidentifyScanRequest.Type;

export const DeidentifyStageResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), stagedId: Schema.String }),
  DeidentifyFailure,
]);
export type DeidentifyStageResult = typeof DeidentifyStageResult.Type;
