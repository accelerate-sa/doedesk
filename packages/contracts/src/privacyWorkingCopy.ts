import * as Schema from "effect/Schema";

import { ProjectId, ThreadId } from "./baseSchemas.ts";
import { ServerProviderConfinementReason } from "./server.ts";

/**
 * The de-identified copy a chat's agent works in. It holds what the person added to the chat
 * and nothing else of their folder. Paths here are paths in the person's own folder.
 */

/** Why a file the person added is not in the copy. */
export const WorkingCopyWithheldReason = Schema.Literals([
  "unsupported",
  "tooLarge",
  /** The file opens only with a password. */
  "encrypted",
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
  /** The chat asks before anything is changed, and the person has not answered yet. */
  "approval",
  /** The turn stopped before its work reached the folder: the person looks first. */
  "interrupted",
  /** The person's file changed after the agent got its copy. */
  "changedUnderneath",
  /** The person's file was deleted, moved or renamed after the agent got its copy. */
  "removedUnderneath",
  /** A folder or a link stands where the person's file was. */
  "replacedUnderneath",
  /** The agent's new file has the name of a file the person already has. */
  "nameTaken",
  /** The file is open in Word, Excel or PowerPoint. */
  "openElsewhere",
  /** The file or folder is read-only, in use, or on a drive that cannot be reached. */
  "unwritable",
  /** An edit inside a PDF or a picture. */
  "document",
  /** The agent changed a picture of an Office file that had parts of it covered. */
  "coveredPicture",
  /** The agent rewrote a part of an Office file that had values removed from it. */
  "removedValues",
  /** A stand-in is left that no value is known for. */
  "standInLeft",
  /** The new file's name holds a stand-in or a removed value. */
  "name",
  /** The agent's version could not be lined up with the person's file. */
  "notFollowed",
  /** The agent's version writes the mark of a removed value where there was none. */
  "movedRedaction",
  /** A link the agent made. */
  "linkOut",
  /** The change would be written through a link that leads out of the folder. */
  "outsideFolder",
  /** The agent removed most of what it was given. */
  "manyDeleted",
  /** An edit of the copy of an attached file, which lies in no folder. */
  "attached",
]);
export type WorkingCopyHeldReason = typeof WorkingCopyHeldReason.Type;

export const WorkingCopyHeldChange = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["edited", "created", "deleted", "renamed", "link"]),
  /** The file in the person's folder, where the change has one. For a rename, its new path. */
  path: Schema.NullOr(Schema.String),
  /** For a rename, the path the file has in the person's folder now. */
  from: Schema.NullOr(Schema.String),
  reason: WorkingCopyHeldReason,
  /** True when the person may carry it out as the agent left it. */
  appliable: Schema.Boolean,
  /** True when the agent's version may be saved as a new file beside the person's own. */
  savable: Schema.Boolean,
  /**
   * The person's own text at the one place that could not be carried, when one place is the
   * reason: the paragraph, or the cell with its address, that had a value removed. Shown under
   * the reason's sentence. It holds real values, like the preview.
   */
  where: Schema.optional(Schema.String),
});
export type WorkingCopyHeldChange = typeof WorkingCopyHeldChange.Type;

/**
 * One thing the person added: a file, or a folder with all it holds. The chat's whole folder is
 * the item whose `path` is the empty string.
 */
export const WorkingCopyItem = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(["file", "folder", "missing"]),
  /** Files of it that are in the copy, and those that could not be put there. */
  files: Schema.Number,
  withheld: Schema.Number,
  /**
   * Of `files`, those made from a review the person confirmed in the De-identification Studio.
   * The rest were checked by detection, with whatever the person marked by hand.
   */
  reviewed: Schema.optional(Schema.Number),
});
export type WorkingCopyItem = typeof WorkingCopyItem.Type;

/** A held change the person settled: what it was, what they chose, and when. */
export const WorkingCopySettledChange = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["edited", "created", "deleted", "renamed", "link"]),
  /** The file in the person's folder, as in the held change. */
  path: Schema.NullOr(Schema.String),
  from: Schema.NullOr(Schema.String),
  /** Why it had been held. */
  reason: WorkingCopyHeldReason,
  resolution: Schema.Literals(["apply", "discard", "saveAsNew"]),
  /** `saveAsNew`: the path, in the person's folder, of the new file the AI's version became. */
  savedAs: Schema.NullOr(Schema.String),
  /** When it was settled, as an ISO time. */
  at: Schema.String,
});
export type WorkingCopySettledChange = typeof WorkingCopySettledChange.Type;

/** One file the person attached to a message of this chat that the copy knows about. */
export const WorkingCopyAttachedFile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** True when the copy was made from a review the person confirmed in the De-identification Studio. */
  reviewed: Schema.Boolean,
  /** Set when the file could not be put in the copy. */
  withheld: Schema.optional(WorkingCopyWithheldReason),
});
export type WorkingCopyAttachedFile = typeof WorkingCopyAttachedFile.Type;

export const WorkingCopyStatus = Schema.Struct({
  check: Schema.optional(
    Schema.Struct({
      runId: Schema.String,
      phase: Schema.Literals(["checking", "longer", "waiting", "choice"]),
      busy: Schema.Boolean,
    }),
  ),
  threadId: ThreadId,
  /** False while the chat works in the person's own folder: unmasked, or not on this engine. */
  active: Schema.Boolean,
  mode: Schema.NullOr(Schema.Literals(["masked", "redacted"])),
  items: Schema.Array(WorkingCopyItem),
  /** Files the person attached to messages of this chat that are in the copy. */
  attached: Schema.Number,
  /** Named files attached to messages of this chat. Optional for older servers that send only `attached`. */
  attachedFiles: Schema.optional(Schema.Array(WorkingCopyAttachedFile)),
  /** Files the person added that are not in the copy, each with its reason. At most 50. */
  withheld: Schema.Array(Schema.Struct({ path: Schema.String, reason: WorkingCopyWithheldReason })),
  held: Schema.Array(WorkingCopyHeldChange),
  /**
   * True when the chat asks before anything is changed (the `approval-required` mode at its last
   * turn): the agent's changes wait in `held` until the person approves them.
   */
  approval: Schema.Boolean,
  /** Set while files are being de-identified: how many of those that need it are done. */
  progress: Schema.NullOr(Schema.Struct({ done: Schema.Number, total: Schema.Number })),
  /** The held changes the person settled last, newest first. At most 50; gone with the chat. */
  settled: Schema.optional(Schema.Array(WorkingCopySettledChange)),
  /**
   * True for a chat that has not been sent yet: `items` is what the person chose for it, and
   * nothing has been read or de-identified. Each file is checked when the first message is sent.
   */
  draft: Schema.optional(Schema.Boolean),
});
export type WorkingCopyStatus = typeof WorkingCopyStatus.Type;

export const WorkingCopyGetRequest = Schema.Struct({ threadId: ThreadId });
export type WorkingCopyGetRequest = typeof WorkingCopyGetRequest.Type;

const Paths = Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
  Schema.isMaxLength(500),
);

/**
 * `add` and `remove` take paths in the person's folder; `.` is the whole folder. `resolve`
 * settles held changes. `projectId` is for a chat that has not been sent yet: the id the chat
 * will be launched with, and the project it will belong to. It is ignored for a chat that exists.
 */
export const WorkingCopyUpdateRequest = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("add"),
    paths: Paths,
    projectId: Schema.optional(ProjectId),
  }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("remove"),
    paths: Paths,
    projectId: Schema.optional(ProjectId),
  }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("resolve"),
    ids: Schema.Array(Schema.String).check(Schema.isMaxLength(500)),
    /**
     * `apply`: as the agent left it. `discard`: the agent's version is thrown away. `saveAsNew`:
     * the agent's version becomes a new file beside the person's own, which is left as it is.
     */
    resolution: Schema.Literals(["apply", "discard", "saveAsNew"]),
  }),
]);

/** Asks what one held change would do, to show the person before they decide. */
export const WorkingCopyHeldPreviewRequest = Schema.Struct({
  threadId: ThreadId,
  id: Schema.String.check(Schema.isMaxLength(64)),
});
export type WorkingCopyHeldPreviewRequest = typeof WorkingCopyHeldPreviewRequest.Type;

/** A held change as text, with the person's real values: their file as it is, and as it would be. */
export const WorkingCopyHeldPreview = Schema.Struct({
  /** The person's file now. Null when there is none, or it cannot be shown as text. */
  before: Schema.NullOr(Schema.String),
  /** The file as the change would leave it. Null for a deletion, or when it is not text. */
  after: Schema.NullOr(Schema.String),
  /** True when either text was cut short. */
  truncated: Schema.Boolean,
});
export type WorkingCopyHeldPreview = typeof WorkingCopyHeldPreview.Type;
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
  /** Changes of the agent's still wait for the person, and the step asked for would lose them. */
  "heldChanges",
  /** The chat would move to another folder while changes of the agent's still wait. */
  "heldChangesFolder",
  /** The held change asked about is not held any more. */
  "settled",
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
  /** `toolNotConfinable`: why the tool cannot be kept in a copy here, as the server's seam says. */
  confinement: Schema.optional(ServerProviderConfinementReason),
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
      case "heldChanges":
        return "Changes your AI made in this chat are still waiting for you. Apply or discard them first: changing the privacy mode starts a new copy, and they would be lost.";
      case "heldChangesFolder":
        return "Changes your AI made in this chat are still waiting for you. Apply or discard them first: moving this chat to another folder starts a new copy, and they would be lost.";
      case "settled":
        return "This change is not waiting any more.";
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
      case "toolNotConfinable": {
        if (this.confinement === "signInUnreachable") {
          return "This AI tool keeps its sign-in where it could not reach it from a de-identified copy of your files, so your message was not sent. Sign in to it again in Settings, under AI accounts, then send again.";
        }
        if (this.confinement === "sandboxBlocked") {
          return "This computer does not allow the protection that keeps an AI tool inside a de-identified copy of your files, so your message was not sent. Ask an administrator to allow it (required on Ubuntu 24.04), or switch this chat to Unmasked.";
        }
        const why =
          this.confinement === "operatingSystem"
            ? "DoeDesk cannot keep an AI tool to a de-identified copy of your files on this operating system yet"
            : this.confinement === "sandboxMissing"
              ? "The program that keeps an AI tool to a de-identified copy of your files is missing on this computer"
              : "This AI tool cannot be kept to a de-identified copy of your files on this computer";
        return `${why}, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.`;
      }
    }
  }
}

/** A count that grows with each change to a chat's copy; clients read the status again. */
export const WorkingCopyChange = Schema.Struct({ threadId: ThreadId, revision: Schema.Number });
export type WorkingCopyChange = typeof WorkingCopyChange.Type;
