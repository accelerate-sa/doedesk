import { makeOfficeHandler, type OfficeFormat } from "./office.ts";
import { WORD_GRAMMAR, WORD_PARTS } from "./officeParts.ts";

/**
 * Word documents: the body, headers, footers, footnotes, endnotes and comments, text that was
 * deleted with changes tracked (it is still in the file), charts and diagrams with the workbooks
 * they were drawn from, what the file says of who wrote it, and every embedded picture.
 */
export const docxFormat: OfficeFormat = {
  family: "docx",
  extension: ".docx",
  mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  name: "Word document",
  textParts: /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/u,
  media: /^word\/media\/[^/]+$/u,
  grammar: WORD_GRAMMAR,
  parts: WORD_PARTS,
};

export const docxHandler = makeOfficeHandler(docxFormat);
