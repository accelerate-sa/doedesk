import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/**
 * The de-identified copy a chat's agent works in. It holds what the person added to the chat
 * and nothing else of their folder. Paths here are paths in the person's own folder.
 */

/** Why a file the person added is not in the copy. */
export const WorkingCopyWithheldReason = Schema.Literals([
  "unsupported",
  "tooLarge",
  "unchecked",
  "unavailable",
  "unreadable",
  "linkOutside",
  "neverMirrored",
  "beyondLimits",
]);
export type WorkingCopyWithheldReason = typeof WorkingCopyWithheldReason.Type;

/** Why a change the agent made was not carried to the person's folder. */
export const WorkingCopyHeldReason = Schema.Literals([
  "changedUnderneath",
  "document",
  "newDocument",
  "name",
  "notFollowed",
  "movedRedaction",
  "linkOut",
  "manyDeleted",
  "attached",
]);
export type WorkingCopyHeldReason = typeof WorkingCopyHeldReason.Type;

export const WorkingCopyHeldChange = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["edited", "created", "deleted", "link"]),
  /** The file in the person's folder, where the change has one. */
  path: Schema.NullOr(Schema.String),
  reason: WorkingCopyHeldReason,
  /** True when the person may carry it out as the agent left it. */
  appliable: Schema.Boolean,
});
export type WorkingCopyHeldChange = typeof WorkingCopyHeldChange.Type;

/** One thing the person added: a file, or a folder with all it holds. */
export const WorkingCopyItem = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(["file", "folder", "missing"]),
  /** Files of it that are in the copy, and those that could not be put there. */
  files: Schema.Number,
  withheld: Schema.Number,
});
export type WorkingCopyItem = typeof WorkingCopyItem.Type;

export const WorkingCopyStatus = Schema.Struct({
  threadId: ThreadId,
  /** False while the chat works in the person's own folder: unmasked, or not on this engine. */
  active: Schema.Boolean,
  mode: Schema.NullOr(Schema.Literals(["masked", "redacted"])),
  items: Schema.Array(WorkingCopyItem),
  /** Files the person attached to messages of this chat that are in the copy. */
  attached: Schema.Number,
  /** Files the person added that are not in the copy, each with its reason. At most 50. */
  withheld: Schema.Array(Schema.Struct({ path: Schema.String, reason: WorkingCopyWithheldReason })),
  held: Schema.Array(WorkingCopyHeldChange),
  /** Set while files are being de-identified: how many of those that need it are done. */
  progress: Schema.NullOr(Schema.Struct({ done: Schema.Number, total: Schema.Number })),
});
export type WorkingCopyStatus = typeof WorkingCopyStatus.Type;

export const WorkingCopyGetRequest = Schema.Struct({ threadId: ThreadId });
export type WorkingCopyGetRequest = typeof WorkingCopyGetRequest.Type;

const Paths = Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
  Schema.isMaxLength(500),
);

/** `add` and `remove` take paths in the person's folder. `resolve` settles held changes. */
export const WorkingCopyUpdateRequest = Schema.Union([
  Schema.Struct({ threadId: ThreadId, action: Schema.Literal("add"), paths: Paths }),
  Schema.Struct({ threadId: ThreadId, action: Schema.Literal("remove"), paths: Paths }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("resolve"),
    ids: Schema.Array(Schema.String).check(Schema.isMaxLength(500)),
    /** `apply`: as the agent left it. `discard`: the agent's version is thrown away. */
    resolution: Schema.Literals(["apply", "discard"]),
  }),
]);
export type WorkingCopyUpdateRequest = typeof WorkingCopyUpdateRequest.Type;

export const WorkingCopyRefusalReason = Schema.Literals([
  /** The chat does not run in a copy: it is unmasked, or its provider is not carried by one. */
  "inactive",
  /** The folder lies where an agent cannot be kept from the real files. */
  "notConfinable",
  /** Privacy is not set up, so nothing can be checked for personal data. */
  "notReady",
  /** Detection could not be reached. */
  "unavailable",
  /** An agent's turn is running in the copy. */
  "busy",
  "failed",
  /** The chat's AI tool cannot be kept inside a copy on this computer. */
  "toolNotConfinable",
  /** A file given with the message could not be put in the copy: the message is not sent. */
  "fileNotAdded",
]);
export type WorkingCopyRefusalReason = typeof WorkingCopyRefusalReason.Type;

export class WorkingCopyError extends Schema.TaggedError<WorkingCopyError>()("WorkingCopyError", {
  threadId: ThreadId,
  reason: WorkingCopyRefusalReason,
  /** `fileNotAdded`: the files, by the names the person knows them by, each with its reason. */
  files: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, reason: WorkingCopyWithheldReason })),
  ),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "inactive":
        return "This chat works in your own folder, so there is no de-identified copy to change.";
      case "notConfinable":
        return "This folder lies outside your home folder, where your AI cannot be kept from the real files. Move it under your home folder to work on it with de-identification, or switch this chat to Unmasked.";
      case "notReady":
        return "DoeDesk privacy is not set up yet, so files cannot be checked for personal data. Open Settings, then Privacy.";
      case "unavailable":
        return "The files could not be checked for personal data, so nothing was given to your AI. Try again in a moment.";
      case "busy":
        return "Your AI is working in this chat's copy right now. Try again when its turn has ended.";
      case "failed":
        return "The de-identified copy could not be prepared.";
      case "fileNotAdded": {
        const files = this.files ?? [];
        const names = files.map((file) => `"${file.name}"`).join(", ");
        const first = files[0]?.reason;
        // What to do is said for the first file: one message, one next step.
        const next =
          first === "unavailable"
            ? "Checking for personal data is not available right now. Try again in a moment."
            : first === "unreadable"
              ? "It could not be opened. Check that it is still there and can be opened, then send again."
              : first === "tooLarge"
                ? "It is too large to check for personal data. Send a smaller file, or send your message without it."
                : first === "unchecked"
                  ? "A part of it could not be checked for personal data. Review it in the Studio, or send your message without it."
                  : "This kind of file cannot be checked for personal data. Save it as a PDF, Word, Excel, PowerPoint, text or picture file, or send your message without it.";
        return `${names === "" ? "A file" : names} could not be given to your AI, so your message was not sent. ${next}`;
      }
      case "toolNotConfinable":
        return "This AI tool cannot be kept to a de-identified copy of your files on this computer, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.";
    }
  }
}

/** A count that grows with each change to a chat's copy; clients read the status again. */
export const WorkingCopyChange = Schema.Struct({ threadId: ThreadId, revision: Schema.Number });
export type WorkingCopyChange = typeof WorkingCopyChange.Type;
