import { isPdfFile } from "../../lib/filePreview";
import { needsWorkspaceFileContents } from "./filePath";

const NATIVE_DOCUMENT_MIME_TYPES: Readonly<Record<string, string>> = {
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  rtf: "application/rtf",
};

/**
 * The type of an Office document, which the phone's own viewer shows: Quick Look on iOS, an
 * installed app on Android. The server cannot read these as text, so they are never opened as
 * source. Null for every other file.
 */
export function nativeDocumentMimeType(path: string): string | null {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension !== undefined && Object.hasOwn(NATIVE_DOCUMENT_MIME_TYPES, extension)
    ? NATIVE_DOCUMENT_MIME_TYPES[extension]!
    : null;
}

/**
 * The viewer a workspace file needs when a web view cannot show it: the phone's document viewer
 * for Office files, and the PDF viewer (native on Android, whose web view renders no PDF) for
 * PDFs. Decided from the file's path, never from the shape of the URL it is served at.
 */
export function workspaceFileViewer(path: string): "document" | "pdf" | null {
  if (nativeDocumentMimeType(path) !== null) return "document";
  return isPdfFile({ name: path }) ? "pdf" : null;
}

/**
 * Whether the file page reads the file as text. An Office document is not text: asking the
 * server for it answers `binary_file`, so the page hands the file to the document viewer instead.
 */
export function needsWorkspaceTextContents(
  input: Parameters<typeof needsWorkspaceFileContents>[0],
): boolean {
  return (
    (input.relativePath === null || nativeDocumentMimeType(input.relativePath) === null) &&
    needsWorkspaceFileContents(input)
  );
}
