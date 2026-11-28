import { makeOfficeHandler, type OfficeFormat } from "./office.ts";
import { DECK_PARTS, SLIDE_GRAMMAR } from "./officeParts.ts";

/**
 * PowerPoint files: every slide and the speaker's notes under each, the masters and layouts
 * slides stand on, charts and diagrams with the workbooks they were drawn from, comments, what
 * the file says of who wrote it, and every embedded picture.
 */
export const pptxFormat: OfficeFormat = {
  family: "pptx",
  extension: ".pptx",
  mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  name: "PowerPoint file",
  textParts: /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)\d+\.xml$/u,
  media: /^ppt\/media\/[^/]+$/u,
  grammar: SLIDE_GRAMMAR,
  parts: DECK_PARTS,
};

export const pptxHandler = makeOfficeHandler(pptxFormat);
