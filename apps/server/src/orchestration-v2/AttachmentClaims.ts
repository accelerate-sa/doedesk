import * as FileSystem from "effect/FileSystem";
import {
  ChatAttachmentId,
  getProviderAttachmentLimitError,
  type ChatAttachment,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isSvgAttachment } from "@t3tools/shared/image";

import { attachmentStoragePaths, extractedTextPath } from "../attachmentPaths.ts";
import {
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  planAttachmentClaim,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as Deidentification from "../privacy/DeidentificationService.ts";
import * as WorkingCopies from "../privacy/WorkingCopies.ts";
import * as DocumentText from "../provider/DocumentText.ts";

export class AttachmentClaimError extends Schema.TaggedError<AttachmentClaimError>()(
  "AttachmentClaimError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const validateAttachmentLimits = Effect.fn("AttachmentClaims.validateAttachmentLimits")(
  function* (attachments: ReadonlyArray<ChatAttachment>) {
    const error = getProviderAttachmentLimitError(attachments);
    if (error) return yield* new AttachmentClaimError({ message: error });
  },
);

export interface ClaimedAttachments {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly claimedPaths: ReadonlyArray<string>;
}

export function attachmentIsPendingUpload(attachment: ChatAttachment): boolean {
  return parseThreadSegmentFromAttachmentId(attachment.id) === PENDING_ATTACHMENT_THREAD_SEGMENT;
}

/** Remove partial claims only before dispatch, or after proving they were not accepted. */
export const releaseClaimedAttachments = Effect.fn("AttachmentClaims.releaseClaimedAttachments")(
  function* (claimedPaths: ReadonlyArray<string>) {
    if (claimedPaths.length === 0) return;
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      claimedPaths.flatMap(attachmentStoragePaths),
      (path) => fileSystem.remove(path, { force: true }).pipe(Effect.ignore),
      {
        concurrency: 1,
        discard: true,
      },
    ).pipe(Effect.uninterruptible);
  },
);

/** Copies preserve the pending retry source after failed bootstrap; the pending sweep reclaims it. */
export const claimPendingAttachments = Effect.fn("AttachmentClaims.claimPendingAttachments")(
  function* (input: {
    readonly threadId: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
  }) {
    yield* validateAttachmentLimits(input.attachments);
    if (
      new Set(input.attachments.map((attachment) => attachment.id)).size !==
      input.attachments.length
    ) {
      return yield* new AttachmentClaimError({
        message: "Duplicate attachment ids are not allowed.",
      });
    }
    if (!input.attachments.some(attachmentIsPendingUpload)) {
      return { attachments: input.attachments, claimedPaths: [] } satisfies ClaimedAttachments;
    }
    const serverConfig = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const claimedPaths: string[] = [];
    const retainedIds: string[] = [];
    const documents = yield* DocumentText.DocumentText;
    const deidentification = yield* Effect.serviceOption(Deidentification.DeidentificationService);
    const workingCopies = yield* Effect.serviceOption(WorkingCopies.WorkingCopies);
    const attachments = yield* Effect.forEach(
      input.attachments,
      (attachment) =>
        Effect.gen(function* () {
          if (!attachmentIsPendingUpload(attachment)) {
            return attachment;
          }
          const claim = planAttachmentClaim({
            attachmentsDir: serverConfig.attachmentsDir,
            threadId: input.threadId,
            attachmentId: attachment.id,
          });
          if (!claim.ok) {
            return yield* new AttachmentClaimError({
              message: `Attachment '${attachment.name}' cannot be sent: ${claim.reason}.`,
            });
          }
          const info = yield* fileSystem.stat(claim.currentPath).pipe(
            Effect.mapError(
              (cause) =>
                new AttachmentClaimError({
                  message: `Attachment '${attachment.name}' cannot be sent: attachment not found.`,
                  cause,
                }),
            ),
          );
          if (Number(info.size) !== attachment.sizeBytes) {
            return yield* new AttachmentClaimError({
              message: `Attachment '${attachment.name}' cannot be sent: stored size does not match.`,
            });
          }
          const normalized: ChatAttachment = {
            ...attachment,
            id: ChatAttachmentId.make(claim.finalId),
            name:
              attachment.type === "file" &&
              isSvgAttachment(attachment) &&
              !/\.svg$/i.test(attachment.name)
                ? `${attachment.name}.svg`
                : attachment.name,
            mimeType: attachment.mimeType.toLowerCase(),
          };
          const expectedPath = resolveAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment: normalized,
          });
          if (expectedPath !== claim.finalPath) {
            return yield* new AttachmentClaimError({
              message: `Attachment '${attachment.name}' cannot be sent: attachment type does not match the upload.`,
            });
          }
          const reviewed = Option.isSome(deidentification)
            ? yield* deidentification.value
                .reviewedCopy({
                  kind: "attachment",
                  attachmentId: attachment.id,
                  name: attachment.name,
                })
                .pipe(Effect.orElseSucceed(() => Option.none<Deidentification.ReviewedCopy>()))
            : Option.none<Deidentification.ReviewedCopy>();
          // The upload as it is, kept where only the review reads it: what is claimed below may
          // be the de-identified copy, and the person can review the file again after sending.
          if (Option.isSome(deidentification)) {
            yield* deidentification.value.retainClaimedOriginal({
              pendingId: attachment.id,
              finalId: claim.finalId,
              originalPath: claim.currentPath,
              name: attachment.name,
            });
            retainedIds.push(claim.finalId);
          }
          // Copies isolate edits from the retry source. Keep the uncancellable copy and rollback registration
          // uninterruptible so cleanup always sees completed writes.
          if (Option.isSome(reviewed)) {
            // What the person redacted in this file is redacted in the rest of the chat too.
            if (Option.isSome(workingCopies)) {
              workingCopies.value.noteRedacted(input.threadId, reviewed.value.redacted);
            }
            yield* fileSystem.writeFile(claim.finalPath, reviewed.value.bytes).pipe(
              Effect.mapError(
                (cause) =>
                  new AttachmentClaimError({
                    message: `Failed to claim attachment '${attachment.name}' for this thread.`,
                    cause,
                  }),
              ),
              Effect.andThen(Effect.sync(() => claimedPaths.push(claim.finalPath))),
              Effect.uninterruptible,
            );
            const extracted = yield* documents.ensure(claim.finalPath);
            if (extracted) claimedPaths.push(extracted);
            return { ...normalized, sizeBytes: reviewed.value.bytes.byteLength };
          }
          yield* fileSystem.copyFile(claim.currentPath, claim.finalPath).pipe(
            Effect.mapError(
              (cause) =>
                new AttachmentClaimError({
                  message: `Failed to claim attachment '${attachment.name}' for this thread.`,
                  cause,
                }),
            ),
            Effect.andThen(Effect.sync(() => claimedPaths.push(claim.finalPath))),
            Effect.uninterruptible,
          );
          const sidecar = extractedTextPath(claim.currentPath);
          if (yield* fileSystem.exists(sidecar).pipe(Effect.orElseSucceed(() => false))) {
            const finalSidecar = extractedTextPath(claim.finalPath);
            yield* fileSystem.copyFile(sidecar, finalSidecar).pipe(
              Effect.andThen(Effect.sync(() => claimedPaths.push(finalSidecar))),
              Effect.onError(() =>
                fileSystem.remove(finalSidecar, { force: true }).pipe(Effect.ignore),
              ),
              Effect.uninterruptible,
              Effect.ignore,
            );
          } else {
            const extracted = yield* documents.ensure(claim.finalPath);
            if (extracted) claimedPaths.push(extracted);
          }
          return normalized;
        }),
      { concurrency: 1 },
    ).pipe(
      Effect.onError(() =>
        releaseClaimedAttachments(claimedPaths).pipe(
          Effect.andThen(
            Option.isSome(deidentification)
              ? Effect.forEach(retainedIds, deidentification.value.removeClaimedOriginal, {
                  discard: true,
                })
              : Effect.void,
          ),
        ),
      ),
    );
    return { attachments, claimedPaths } satisfies ClaimedAttachments;
  },
);
