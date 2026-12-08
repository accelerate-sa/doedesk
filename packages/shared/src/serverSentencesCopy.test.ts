import {
  ServerProviderConfinementReason,
  ThreadId,
  UNMASKED_SEALED_REFUSAL,
  WorkingCopyError,
  WorkingCopyRefusalReason,
  WorkingCopyWithheldReason,
} from "@t3tools/contracts";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { sealedToolTitle, serverSentence } from "./serverSentencesCopy.ts";

// Stands in for a language: shows which sentences were handed over for translation.
const translated = ((message: unknown) =>
  typeof message === "string" || (typeof message === "object" && message !== null)
    ? "<t>"
    : message) as M;

describe("sentences the server writes in English", () => {
  it("hands over the fixed ones a person meets, with their values, and leaves the rest", () => {
    for (const sentence of [
      "Cancelled because the server shut down before the provider work completed.",
      "DoeDesk restarted and resumed this turn",
      UNMASKED_SEALED_REFUSAL,
      "Codex provider status has not been checked in this session yet.",
      'The worker answered 401: {"error":"invalid api key"}',
    ]) {
      expect(serverSentence(sentence, translated)).toBe("<t>");
      // English reads as the server wrote it.
      expect(serverSentence(sentence)).toBe(sentence);
    }
    const other = "The provider refused the request: quota exceeded.";
    expect(serverSentence(other, translated)).toBe(other);
  });

  it("hands over every reason a message was not sent, as the contract writes it", () => {
    const threadId = ThreadId.make("thread-1");
    const files = (reason: (typeof WorkingCopyWithheldReason.literals)[number]) => [
      { name: "lease.pdf", reason },
      { name: "notes.docx", reason },
    ];
    // Built from the server's own class, so a sentence reworded there fails here.
    const sentences = [
      ...WorkingCopyRefusalReason.literals.map(
        (reason) => new WorkingCopyError({ threadId, reason }).message,
      ),
      ...ServerProviderConfinementReason.literals.map(
        (confinement) =>
          new WorkingCopyError({ threadId, reason: "toolNotConfinable", confinement }).message,
      ),
      ...WorkingCopyWithheldReason.literals.map(
        (reason) =>
          new WorkingCopyError({ threadId, reason: "fileNotAdded", files: files(reason) }).message,
      ),
    ];
    for (const sentence of sentences) {
      expect(serverSentence(sentence, translated)).toMatch(/^<t>( <t>)?$/u);
      expect(serverSentence(sentence)).toBe(sentence);
    }
    // The files' names stay as they are; only the words around them are said in the language.
    const named = new WorkingCopyError({
      threadId,
      reason: "fileNotAdded",
      files: files("tooLarge"),
    }).message;
    const seen: Array<unknown> = [];
    serverSentence(named, ((message: unknown) => {
      seen.push(message);
      return "";
    }) as M);
    expect(JSON.stringify(seen)).toContain("lease.pdf");
    // A next step this version does not know is left as the server wrote it.
    expect(
      serverSentence(
        "A file could not be given to your AI, so your message was not sent. Ask your administrator.",
        translated,
      ),
    ).toBe("<t> Ask your administrator.");
  });

  it("hands over why a chat's sandbox did not start, with the AI tool's name", () => {
    for (const sentence of [
      "Codex is not signed in on this computer. Open Codex, sign in, and try again.",
      "Claude Code is not signed in on this computer. Open Claude Code, sign in, and try again.",
      "Codex's sign-in has to be renewed before a Masked or Redacted chat can use it. Open Codex once, then try again.",
      "DoeDesk could not start the protection that keeps your AI inside the copy of your files, so your message was not sent. Send it again; if this keeps happening, install DoeDesk again.",
    ]) {
      expect(serverSentence(sentence, translated)).toBe("<t>");
      expect(serverSentence(sentence)).toBe(sentence);
    }
    const program =
      "A Masked or Redacted chat on Windows needs Antigravity's own program file (.exe). Install Antigravity in Settings, under AI accounts, and try again.";
    expect(serverSentence(program, translated)).toBe("<t> <t>");
    expect(serverSentence(program)).toBe(program);
  });

  it("hands over a folder's demand for review, with its count and its files' names", () => {
    const required = (count: number, sample: string) =>
      `${count} file${count === 1 ? "" : "s"} in this folder ${count === 1 ? "has" : "have"} not been reviewed yet (${sample}). Open Review files in the header to review them, or choose another answer than "Always require my review" there.`;
    for (const sentence of [
      "Folder files need review before AI reads them",
      "DoeDesk could not check this folder's de-identification review status, so the turn was not started. Open Review files in the header and try again.",
      required(1, "lease.docx"),
      required(5, "lease.docx, annex.docx, notes.txt, …"),
    ]) {
      expect(serverSentence(sentence, translated)).toBe("<t>");
      expect(serverSentence(sentence)).toBe(sentence);
    }
  });

  it("names the sealed-file tools for a person under any spelling a provider gives", () => {
    for (const label of ["ask_documents", "mcp__t3-code__ask_documents", "Ask documents"]) {
      expect(sealedToolTitle(label)).toBe("Ask about sealed files");
    }
    expect(sealedToolTitle("t3-code.fill_sealed")).toBe("Make a finished file");
    expect(sealedToolTitle("list sealed")).toBe("List sealed files");
    expect(sealedToolTitle("read_file")).toBeUndefined();
    expect(sealedToolTitle(null)).toBeUndefined();
  });
});
