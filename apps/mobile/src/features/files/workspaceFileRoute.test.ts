import { describe, expect, it } from "vite-plus/test";

import {
  nativeDocumentMimeType,
  needsWorkspaceTextContents,
  workspaceFileViewer,
} from "./workspaceFileRoute";

describe("workspaceFileViewer", () => {
  it("opens Office documents in the phone's document viewer", () => {
    for (const name of [
      "Contract.docx",
      "Contract.doc",
      "Budget.xlsx",
      "Budget.xls",
      "Pitch.pptx",
      "Pitch.ppt",
      "Notes.rtf",
    ]) {
      expect(workspaceFileViewer(`clients/acme/${name}`), name).toBe("document");
    }
  });

  it("matches the extension whatever its case or the path's separators", () => {
    expect(workspaceFileViewer("C:\\Matters\\Acme\\CONTRACT.DOCX")).toBe("document");
    expect(workspaceFileViewer("/Users/me/matters/Signed Lease.PDF")).toBe("pdf");
  });

  it("opens PDFs in the PDF viewer, from the path alone", () => {
    expect(workspaceFileViewer("filings/brief.pdf")).toBe("pdf");
  });

  it("goes by the last extension", () => {
    expect(workspaceFileViewer("export.pdf.docx")).toBe("document");
    expect(workspaceFileViewer("export.docx.pdf")).toBe("pdf");
    expect(workspaceFileViewer("report.docx.txt")).toBeNull();
  });

  it("leaves text, web pages, media and unknown files to the other viewers", () => {
    for (const path of ["README.md", "index.html", "photo.png", "clip.mp4", "data.csv", "docx"]) {
      expect(workspaceFileViewer(path), path).toBeNull();
    }
  });
});

describe("nativeDocumentMimeType", () => {
  it("names the type the document viewer is handed", () => {
    expect(nativeDocumentMimeType("a.docx")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(nativeDocumentMimeType("a.xls")).toBe("application/vnd.ms-excel");
    expect(nativeDocumentMimeType("a.rtf")).toBe("application/rtf");
    expect(nativeDocumentMimeType("a.txt")).toBeNull();
  });

  it("names no type for a path without an extension", () => {
    expect(nativeDocumentMimeType("docx")).toBeNull();
    expect(nativeDocumentMimeType("folder.docx/readme")).toBeNull();
  });
});

describe("needsWorkspaceTextContents", () => {
  const source = { metadataKind: "file", activeMode: "source" } as const;

  // The server answers `binary_file` for these, which the file page showed as "File unavailable".
  it("never asks the server for an Office document's text", () => {
    for (const relativePath of ["Contract.docx", "Budget.xls", "Pitch.pptx", "Notes.rtf"]) {
      expect(needsWorkspaceTextContents({ ...source, relativePath }), relativePath).toBe(false);
    }
  });

  it("still reads source and Markdown files", () => {
    expect(needsWorkspaceTextContents({ ...source, relativePath: "src/index.ts" })).toBe(true);
    expect(
      needsWorkspaceTextContents({
        relativePath: "README.md",
        metadataKind: "file",
        activeMode: "preview",
      }),
    ).toBe(true);
  });

  it("reads nothing for a directory or a missing path", () => {
    expect(
      needsWorkspaceTextContents({
        relativePath: "src",
        metadataKind: "directory",
        activeMode: "source",
      }),
    ).toBe(false);
    expect(needsWorkspaceTextContents({ ...source, relativePath: null })).toBe(false);
  });
});
