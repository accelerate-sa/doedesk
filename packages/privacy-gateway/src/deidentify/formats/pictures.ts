import type { EntityKind } from "../../placeholders.ts";
import { type DeidentificationMode, REDACTED_LABEL } from "../../pseudonymizer.ts";
import {
  type CodeInspection,
  type DetectedCode,
  detectCodes,
  searchCodeTexts,
} from "../../redaction/barcodes.ts";
import type { Point } from "../../redaction/geometry.ts";
import { decodeImage, padRaster, type Raster } from "../../redaction/raster.ts";
import {
  DEFAULT_REDACTION_POLICY,
  type ImageRedactor,
  type KnownValue,
  makeImageRedactor,
  paintRegions,
  type RedactionPolicy,
  type RedactionResult,
  type RedactedRegion,
  documentMatches,
  UNREADABLE_LABEL,
} from "../../redaction/redactImage.ts";
import type { PageWords } from "../../redaction/words.ts";
import { autoItemId, type CodeSaid, type LayerItem, type NormalizedPoint } from "../layer.ts";
import { type DeidentifyContext, labelOfKind } from "./shared.ts";

/**
 * What the picture formats share: a picture on its own, a page of a PDF and a picture inside a
 * document are all read, searched and painted the same way.
 */

/** One thing found in a picture, before it is given a place in a file. */
export interface PictureFinding {
  readonly polygon: ReadonlyArray<NormalizedPoint>;
  readonly kind: EntityKind;
  readonly label: string;
  readonly preview?: string | undefined;
  readonly origin: NonNullable<LayerItem["origin"]>;
  readonly code?: CodeSaid | undefined;
  /** False for a code that was decoded and holds nothing personal: found, and left open. */
  readonly hide: boolean;
}

export interface PictureAnalysis {
  readonly findings: ReadonlyArray<PictureFinding>;
  readonly contained?: ReadonlyArray<KnownValue> | undefined;
  readonly warnings: ReadonlyArray<string>;
  readonly reviewWith?: Extract<RedactionResult, { kind: "redacted" }>["reviewWith"];
  readonly size?: { readonly width: number; readonly height: number };
}

/** The values read in a picture's writing: what the rest of its file should be searched for. */
export const valuesIn = (analysis: PictureAnalysis): ReadonlyArray<KnownValue> => [
  ...(analysis.contained ?? []),
  ...analysis.findings.flatMap((finding) =>
    finding.origin === "value" && finding.preview !== undefined
      ? [{ kind: finding.kind, surface: finding.preview }]
      : [],
  ),
];

/** Complete each page from the same evidence, independently of processing order. */
export const reconcilePictures = (values: ReadonlyArray<KnownValue>) => {
  const find = documentMatches(values);
  return async (
    analysis: PictureAnalysis,
    raster: () => Promise<Raster>,
  ): Promise<PictureAnalysis> => {
    const draw = analysis.reviewWith?.(find);
    const size = analysis.size;
    if (!draw || !size) return analysis;
    const added = await draw(await raster());
    return {
      ...analysis,
      findings: [...analysis.findings, ...added.map((region) => findingOf(region, size))],
    };
  };
};

/**
 * A copy for a person to review is as large as the file it came from, and the reader is asked
 * once: what the person sees on the page is the check a second reading would have been.
 */
const EXPORT_POLICY: Partial<RedactionPolicy> = {
  maxOutputEdge: 1_000_000,
  maxOutputPixels: 1_000_000_000,
  verify: false,
  renderOutput: false,
};

const WHOLE: ReadonlyArray<NormalizedPoint> = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export const isUnreadPicture = (item: LayerItem): boolean =>
  !item.overridden &&
  item.origin === "unreadable" &&
  (item.target.type === "region" || item.target.type === "media") &&
  JSON.stringify(item.target.polygon) === JSON.stringify(WHOLE);

const share = (value: number, of: number): number =>
  Math.min(1, Math.max(0, value / Math.max(1, of)));

const normalized = (
  polygon: ReadonlyArray<Point>,
  width: number,
  height: number,
): ReadonlyArray<NormalizedPoint> =>
  polygon.map((point) => ({ x: share(point.x, width), y: share(point.y, height) }));

const policyOf = (context: DeidentifyContext): RedactionPolicy => ({
  ...DEFAULT_REDACTION_POLICY,
  ...EXPORT_POLICY,
  ...context.policy,
});

/** The picture as it is painted on: a very small one sits on the canvas the reader was shown. */
export const paintable = async (bytes: Buffer, context: DeidentifyContext): Promise<Raster> => {
  const policy = policyOf(context);
  return padRaster((await decodeImage(bytes)).raster, policy.minReadEdge, policy.minReadEdge);
};

const saidOf = (format: string, inspection: CodeInspection): CodeSaid => ({
  symbology: /QRCode$/u.test(format) ? "qr" : "barcode",
  holds: inspection.holds,
  ...(inspection.kinds === undefined ? {} : { kinds: inspection.kinds }),
  ...(inspection.host === undefined ? {} : { host: inspection.host }),
});

const codeFinding = (
  code: DetectedCode,
  width: number,
  height: number,
  policy: RedactionPolicy,
): PictureFinding => ({
  polygon: normalized(code.polygon, width, height),
  kind: code.inspection.kind,
  label: code.inspection.summary,
  preview: code.text,
  origin: "code",
  code: saidOf(code.format, code.inspection),
  hide: policy.codes === "all" || code.inspection.identifying,
});

const redactors = new WeakMap<DeidentifyContext, ImageRedactor>();

const redactorOf = (context: DeidentifyContext): ImageRedactor | undefined => {
  if (context.reader === undefined) return undefined;
  let redactor = redactors.get(context);
  if (redactor === undefined) {
    redactor = makeImageRedactor({
      reader: context.reader,
      pseudonymizer: context.pseudonymizer,
      policy: policyOf(context),
    });
    redactors.set(context, redactor);
  }
  return redactor;
};

const findingOf = (
  region: RedactedRegion,
  size: { readonly width: number; readonly height: number },
): PictureFinding => ({
  polygon: normalized(region.polygon, size.width, size.height),
  kind: region.kind,
  label:
    region.code?.inspection.summary ??
    (region.source === "value"
      ? labelOfKind(region.kind)
      : region.source === "ink"
        ? "Marks that could not be read"
        : "Writing that could not be read"),
  preview: region.surface,
  origin: region.source,
  ...(region.code === undefined
    ? {}
    : { code: saidOf(region.code.format, region.code.inspection) }),
  hide: region.covered,
});

const findingsOf = (
  result: Extract<RedactionResult, { readonly kind: "redacted" }>,
): PictureAnalysis => ({
  findings: result.regions.map((region) => findingOf(region, result)),
  warnings: [],
  reviewWith: result.reviewWith,
  size: { width: result.width, height: result.height },
  contained: result.contained,
});

/** Fail-closed result for a picture or page whose text could not be read: hidden whole, codes checked locally. */
export const unreadRasterAnalysis = async (
  raster: Raster,
  warning: string,
  context: DeidentifyContext,
  precomputedCodes?: ReadonlyArray<DetectedCode>,
): Promise<PictureAnalysis> => {
  const policy = policyOf(context);
  const warnings = [warning];
  const findings: Array<PictureFinding> = [
    {
      polygon: WHOLE,
      kind: "OTHER",
      label: "Picture that was not read",
      origin: "unreadable",
      hide: true,
    },
  ];
  if (policy.codes !== "off") {
    try {
      const padded = padRaster(raster, policy.minReadEdge, policy.minReadEdge);
      const rawCodes =
        precomputedCodes !== undefined && padded === raster
          ? precomputedCodes
          : await detectCodes(padded);
      const codes =
        rawCodes.length === 0
          ? []
          : await searchCodeTexts(rawCodes, (texts) =>
              context.pseudonymizer.find(texts, context.neverMask ?? []),
            );
      for (const code of codes) {
        findings.push(codeFinding(code, padded.width, padded.height, policy));
      }
    } catch (cause) {
      warnings.push(`codes-unchecked: ${cause instanceof Error ? cause.message : "unknown"}`);
    }
  }
  return { findings, warnings };
};

/**
 * Everything in one picture: the values in its writing, what could not be read, and its QR
 * codes and barcodes. Nothing is painted and no stand-in is made. A picture that could not be
 * read at all is given back hidden whole: a person may open it, the engine does not.
 */
export const analysePicture = async (
  bytes: Buffer,
  context: DeidentifyContext,
  /** Values found elsewhere in the picture's file: marked here too, wherever they stand. */
  known: ReadonlyArray<KnownValue> = [],
): Promise<PictureAnalysis> => {
  const policy = policyOf(context);
  const result = await redactorOf(context)?.redact(bytes, context.neverMask ?? [], "redact", known);
  if (result?.kind === "redacted") return findingsOf(result);
  // Not read: its codes are still decoded here, and the rest is hidden until a person looks.
  const warnings = [result === undefined ? "no-reader" : `unread-picture: ${result.reason}`];
  const findings: Array<PictureFinding> = [
    {
      polygon: WHOLE,
      kind: "OTHER",
      label: "Picture that was not read",
      origin: "unreadable",
      hide: true,
    },
  ];
  if (policy.codes !== "off") {
    try {
      const raster = await paintable(bytes, context);
      const codes = await searchCodeTexts(await detectCodes(raster), (texts) =>
        context.pseudonymizer.find(texts, context.neverMask ?? []),
      );
      for (const code of codes) {
        findings.push(codeFinding(code, raster.width, raster.height, policy));
      }
    } catch (cause) {
      warnings.push(`codes-unchecked: ${cause instanceof Error ? cause.message : "unknown"}`);
    }
  }
  return { findings, warnings };
};

/**
 * Same analysis as `analysePicture`, using an already-rendered raster and pre-read page words
 * (such as one page from a PDF sent directly to the reading service).
 */
export const analysePreparedPicture = async (
  raster: Raster,
  read: { readonly page: PageWords; readonly text: string },
  context: DeidentifyContext,
  known: ReadonlyArray<KnownValue> = [],
  precomputedCodes?: ReadonlyArray<DetectedCode>,
): Promise<PictureAnalysis> => {
  const result = await redactorOf(context)?.redactPrepared?.(
    raster,
    read,
    context.neverMask ?? [],
    "redact",
    known,
    precomputedCodes,
  );
  if (result?.kind === "redacted") return findingsOf(result);
  const warning = result === undefined ? "no-reader" : `unread-picture: ${result.reason}`;
  return unreadRasterAnalysis(raster, warning, context, precomputedCodes);
};

/** The automatic layer item for a finding, at the place `targetOf` gives its outline. */
export const pictureItem = (
  finding: PictureFinding,
  target: LayerItem["target"],
  mode: DeidentificationMode,
): LayerItem => ({
  id: autoItemId(target, finding.kind, finding.preview ?? finding.origin),
  source: "auto",
  action: finding.hide ? mode : "keep",
  kind: finding.kind,
  label: finding.label,
  ...(finding.preview === undefined ? {} : { preview: finding.preview }),
  origin: finding.origin,
  ...(finding.code === undefined ? {} : { code: finding.code }),
  target,
});

/**
 * What a box over an item says. A masked value shows its stand-in, made here. A box over
 * something with no value to keep (writing that was not read, a box a person drew) cannot be
 * undone whatever its action says, and says so.
 */
const boxLabel = (item: LayerItem, context: DeidentifyContext): string => {
  if (item.action === "redact") return REDACTED_LABEL;
  if (item.preview !== undefined && item.preview.trim() !== "") {
    return context.pseudonymizer.tokenFor(item.kind, item.preview);
  }
  return item.source === "auto" ? UNREADABLE_LABEL : REDACTED_LABEL;
};

const boundsOf = (points: ReadonlyArray<NormalizedPoint>) => ({
  left: Math.min(...points.map((p) => p.x)),
  right: Math.max(...points.map((p) => p.x)),
  top: Math.min(...points.map((p) => p.y)),
  bottom: Math.max(...points.map((p) => p.y)),
});

/** Paints the boxes of every item that is not kept, and records what each one says. */
export const paintItems = (
  raster: Raster,
  items: ReadonlyArray<LayerItem & { readonly polygon: ReadonlyArray<NormalizedPoint> }>,
  context: DeidentifyContext,
  replacements: Map<string, string>,
): Raster => {
  const strict = items
    .filter((item) => item.action === "redact")
    .map((item) => boundsOf(item.polygon));
  // A manual redaction has no transcript. An overlapping OCR mask must not store it.
  const touchesRedaction = (polygon: ReadonlyArray<NormalizedPoint>) => {
    if (!strict.length) return false;
    const a = boundsOf(polygon);
    return strict.some(
      (b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
    );
  };
  const boxes = items
    .filter((item) => item.action !== "keep")
    .map((item) => {
      const label =
        item.action === "mask" && touchesRedaction(item.polygon)
          ? REDACTED_LABEL
          : boxLabel(item, context);
      replacements.set(item.id, label);
      return { polygon: item.polygon, label };
    });
  return boxes.length === 0 ? raster : paintRegions(raster, boxes, policyOf(context)).raster;
};
