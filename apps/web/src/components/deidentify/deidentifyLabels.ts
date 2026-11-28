import type {
  DeidentifyFailureReason,
  DeidentifyFamily,
  DeidentifyFileStatus,
  DeidentifyItem,
  DeidentifyOfficePart,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import {
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  type LucideIcon,
  PresentationIcon,
} from "lucide-react";

import { getActiveLocale, type MessageResolver } from "~/i18n/messages";

import { columnLetter } from "./deidentifyModel";

/** What a found value is, in the app's language. The server's own label is English. */
const KIND_LABELS: Readonly<Record<string, string>> = {
  PERSON: msg("Name", { $context: "a person's name" }),
  ORG: msg("Organisation"),
  LOCATION: msg("Place"),
  ADDRESS: msg("Address"),
  PHONE: msg("Phone number"),
  EMAIL: msg("Email address"),
  ID: msg("ID number"),
  IBAN: msg("IBAN"),
  ACCOUNT: msg("Account number"),
  DATE: msg("Date"),
  URL: msg("Link", { $context: "a web address" }),
  AMOUNT: msg("Amount", { $context: "an amount of money" }),
  PARCEL: msg("Parcel", { $context: "a parcel of land" }),
  DEED: msg("Deed", { $context: "a title deed" }),
  CASE: msg("Case", { $context: "a court case" }),
};

/** What a part of an Office file is called. A body and a slide need no name. */
const PART_ROLE_LABELS: Readonly<Record<DeidentifyOfficePart["role"], string | null>> = {
  body: null,
  slide: null,
  header: msg("Header", { $context: "the header of a document's pages" }),
  footer: msg("Footer", { $context: "the footer of a document's pages" }),
  footnotes: msg("Footnotes"),
  endnotes: msg("Endnotes"),
  comments: msg("Comments", { $context: "comments in the margin of a document" }),
  notes: msg("Notes", { $context: "the speaker's notes under a slide" }),
  master: msg("Slide master", { $context: "the template every slide of a deck is built on" }),
  layout: msg("Slide layout", { $context: "the arrangement a slide takes from its template" }),
  chart: msg("Chart", { $context: "a chart inside a document, shown as a box" }),
  diagram: msg("Diagram", { $context: "a diagram inside a document, shown as a box" }),
  workbook: msg("Workbook data", {
    $context: "the spreadsheet data behind a chart, or a workbook's own names",
  }),
  sheet: msg("Formulas and links", {
    $context: "what a spreadsheet's sheet holds beside the values of its cells",
  }),
  properties: msg("Document properties", {
    $context: "who wrote a file and for which company, as the file records it",
  }),
  other: msg("Other text in the file"),
};

export const partRoleLabel = (
  role: DeidentifyOfficePart["role"],
  resolve: MessageResolver,
): string | null => {
  const label = PART_ROLE_LABELS[role];
  return label === null ? null : resolve(label);
};

/** The kinds of part a file is shown as: the rest are listed only where something is marked. */
export const isShownPartRole = (role: DeidentifyOfficePart["role"]): boolean =>
  role === "body" ||
  role === "slide" ||
  role === "header" ||
  role === "footer" ||
  role === "footnotes" ||
  role === "endnotes" ||
  role === "comments" ||
  role === "notes";

/**
 * What a person reads where a value is redacted. The copy itself, and what the AI gets, say
 * `DEIDENTIFY_REDACTED_LABEL` in every language.
 */
export const REDACTED_SHOWN = msg("[REDACTED]", {
  $context: "label shown over a redacted value in a file preview",
});

const MARKED_BY_HAND = msg("Marked by hand");
const UNREAD_WRITING = msg("Unread writing");
const UNREAD_MARKS = msg("Unread marks");

/** The cells an item covers, the way a spreadsheet names them: B2 or B2:D7. */
const cellsName = (item: DeidentifyItem): string | undefined => {
  const { target } = item;
  if (target.type !== "cells" || target.scope === "column" || target.scope === "row") {
    return undefined;
  }
  const first = `${columnLetter(target.startColumn)}${target.startRow + 1}`;
  if (target.scope === "cell" || target.endRow === null || target.endColumn === null) return first;
  return `${first}:${columnLetter(target.endColumn)}${target.endRow + 1}`;
};

/** What a code holds, by the server's word for it. Whole strings: the scanner reads literals. */
const CODE_LABELS: Readonly<Record<string, string>> = {
  "tax-invoice": msg(
    "{code, select, qr {QR code} other {Barcode}}: tax invoice (seller, VAT number, time, totals)",
  ),
  "contact-card": msg("{code, select, qr {QR code} other {Barcode}}: contact card"),
  "boarding-pass": msg(
    "{code, select, qr {QR code} other {Barcode}}: boarding pass (passenger name, booking reference)",
  ),
  "verification-link": msg(
    "{code, select, qr {QR code} other {Barcode}}: verification link ({host})",
  ),
  "record-link": msg("{code, select, qr {QR code} other {Barcode}}: link to a record ({host})"),
  "identifier-link": msg(
    "{code, select, qr {QR code} other {Barcode}}: link holding an identifier ({host})",
  ),
  "web-link": msg("{code, select, qr {QR code} other {Barcode}}: web link ({host})"),
  // No `$context`: a message that carries one takes no values where it is said.
  values: msg("{code, select, qr {QR code} other {Barcode}}: {kinds}"),
  unchecked: msg("{code, select, qr {QR code} other {Barcode}}: could not be checked"),
  nothing: msg("{code, select, qr {QR code} other {Barcode}}: no personal data found"),
};

/** A code's label in the app's language, or nothing when the server said it in words only. */
const codeLabel = (item: DeidentifyItem, resolve: MessageResolver): string | undefined => {
  const { code } = item;
  const label = code === undefined ? undefined : CODE_LABELS[code.holds];
  if (code === undefined || label === undefined) return undefined;
  const kinds = (code.kinds ?? []).map((kind) => {
    const known = KIND_LABELS[kind];
    return known === undefined ? kind : resolve(known);
  });
  return resolve(label, {
    code: code.symbology,
    host: code.host ?? "",
    kinds: new Intl.ListFormat(getActiveLocale(), { type: "conjunction" }).format(kinds),
  });
};

const COLUMN = msg("Column {name}");
const ROW = msg("Row {number}");

export const itemLabel = (item: DeidentifyItem, resolve: MessageResolver): string => {
  if (item.source === "manual") {
    // A mark on cells is named by the cells: there are no words under it to show.
    const { target } = item;
    if (target.type === "cells" && target.scope === "column") {
      return resolve(COLUMN, { name: columnLetter(target.startColumn) });
    }
    if (target.type === "cells" && target.scope === "row") {
      return resolve(ROW, { number: target.startRow + 1 });
    }
    return cellsName(item) ?? resolve(MARKED_BY_HAND);
  }
  if (item.origin === "unreadable") return resolve(UNREAD_WRITING);
  if (item.origin === "ink") return resolve(UNREAD_MARKS);
  // What a code holds only the server knows: it says so in `code`, and in English in `label`.
  if (item.origin === "code") return codeLabel(item, resolve) ?? item.label;
  const known = KIND_LABELS[item.kind];
  return known === undefined ? item.label : resolve(known);
};

const NUMBERED = msg("{label} {number}");

/**
 * What stands for a masked value where the copy is shown before one has been made: its kind
 * and its number among the file's values of that kind, so two people are not both "Name".
 */
export const numberedLabel = (
  item: DeidentifyItem,
  numbered: { readonly kind: string; readonly number: number } | undefined,
  resolve: MessageResolver,
): string => {
  if (numbered === undefined) return itemLabel(item, resolve);
  const known = KIND_LABELS[numbered.kind];
  return resolve(NUMBERED, {
    label: known === undefined ? item.label : resolve(known),
    number: numbered.number,
  });
};

export const FAMILY_ICONS: Readonly<Record<DeidentifyFamily, LucideIcon>> = {
  text: FileTextIcon,
  image: FileImageIcon,
  pdf: FileTextIcon,
  csv: FileSpreadsheetIcon,
  xlsx: FileSpreadsheetIcon,
  docx: FileTextIcon,
  pptx: PresentationIcon,
};

export const STATUS_LABELS: Readonly<Record<DeidentifyFileStatus, string>> = {
  notScanned: msg("Not checked yet"),
  unreviewed: msg("Needs review"),
  stale: msg("Changed since review"),
  reviewed: msg("Reviewed"),
  skipped: msg("Skipped"),
};

export const STATUS_DOTS: Readonly<Record<DeidentifyFileStatus, string>> = {
  notScanned: "bg-muted-foreground/40",
  unreviewed: "bg-warning",
  stale: "bg-destructive",
  reviewed: "bg-success",
  skipped: "bg-muted-foreground/40",
};

export const FAILURE_LABELS: Readonly<Record<DeidentifyFailureReason, string>> = {
  unsupported: msg("This kind of file cannot be opened here."),
  missing: msg("The file is not where it was."),
  tooLarge: msg("The file is too large to open here."),
  unreadable: msg("The file could not be opened."),
  unavailable: msg("Checking is not available right now. Try again in a moment."),
  invalid: msg("The file could not be opened."),
};
