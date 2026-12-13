import {
  type NewlyGiven,
  newlyGivenOf,
  reviewStopOf,
} from "@t3tools/client-runtime/state/chat-copy";
import type {
  ChatPrivacyMode,
  DeidentifyFileRef,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyMode,
  DeidentifyRuleRefusal,
  DeidentifyWorkspaceFile,
  EnvironmentId,
  PrivacyVaultRefusal,
  ScopedThreadRef,
} from "@t3tools/contracts";

import { useChatCopyStatus } from "./chat-copy";
import { usePrivacyActions } from "./privacy";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** A file attached to the message from this phone, once the computer holds it. */
export interface ReviewStopAttachment {
  readonly id: string;
  readonly name: string;
  /** Null while the computer does not hold the file yet: it is checked there when sent. */
  readonly ref: DeidentifyFileRef | null;
}

/** A message held on the phone because it gives the AI files it has not been given before. */
export interface ReviewStopRequest {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  /** `strict`: the folder requires the person's review, so there is no sending without it. */
  readonly kind: "ask" | "strict";
  /** The chat's mode, which a file's values take unless the person chose otherwise. */
  readonly mode: DeidentifyMode;
  readonly items: ReadonlyArray<NewlyGiven>;
  readonly attachments: ReadonlyArray<ReviewStopAttachment>;
  /** The folder's files as the computer listed them when the message was held. */
  readonly files: ReadonlyArray<DeidentifyWorkspaceFile>;
}

interface Pending {
  readonly request: ReviewStopRequest;
  readonly settle: (send: boolean) => void;
}

const pending = new Map<string, Pending>();
let nextId = 0;

/**
 * Holds a message for the person. The sheet reads the request by its id, since a route carries
 * only what can be written down; `decided` settles once, with whether to send.
 */
export const holdForReview = (
  request: ReviewStopRequest,
): { readonly id: string; readonly decided: Promise<boolean> } => {
  nextId += 1;
  const id = `review-stop-${nextId}`;
  const decided = new Promise<boolean>((resolve) => {
    pending.set(id, {
      request,
      settle: (send) => {
        pending.delete(id);
        resolve(send);
      },
    });
  });
  return { id, decided };
};

export const heldForReview = (id: string): ReviewStopRequest | null =>
  pending.get(id)?.request ?? null;

/** Sends the held message or lets it go. A request settled before is left as it was. */
export const settleReviewStop = (id: string, send: boolean): void => pending.get(id)?.settle(send);

export interface ReviewStopComputer {
  /** Checks files that nothing has looked at yet. Null when the computer did not answer. */
  readonly scan: (
    paths: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<DeidentifyWorkspaceFile> | null>;
  /** What was found in one file. Null when it cannot be opened for review from here. */
  readonly found: (file: DeidentifyFileRef) => Promise<DeidentifyLayer | null>;
  readonly update: (
    file: DeidentifyFileRef,
    changes: ReadonlyArray<DeidentifyLayerChange>,
  ) => Promise<DeidentifyLayer | null>;
  /**
   * Stops hiding words: in this folder's files and the messages of its chats, or in every chat
   * on the computer. Only the person asks for this, and the computer refuses what may never be
   * sent as written. Answers null once the words are on the list, or why they are not.
   */
  readonly neverHide: (scope: NeverHideScope, words: string) => Promise<NeverHideRefusal | null>;
}

export type NeverHideScope = "folder" | "everywhere";

/** `forbidden`: this device may not change that list. */
export type NeverHideRefusal = DeidentifyRuleRefusal | PrivacyVaultRefusal | "forbidden";

/** The review of a folder's files, asked of the computer the chat runs on. */
export function useReviewStopComputer(
  environmentId: EnvironmentId,
  projectId: string,
): ReviewStopComputer {
  // A refusal is said in the sheet, in the person's language.
  const quiet = { reportFailure: false } as const;
  const scan = useAtomCommand(serverEnvironment.scanDeidentifyWorkspace, quiet);
  const found = useAtomCommand(serverEnvironment.readDeidentifyFound, quiet);
  const update = useAtomCommand(serverEnvironment.updateDeidentifyLayer, quiet);
  const privacy = usePrivacyActions(environmentId);
  return {
    neverHide: async (scope, words) => {
      if (scope === "folder") {
        const result = await privacy.rules({
          projectId,
          change: { type: "neverHide", phrase: words },
        });
        return result === null ? "unavailable" : result.ok ? null : result.reason;
      }
      const result = await privacy.changeVault({ action: "stopMaskingValue", value: words });
      // The computer's list is a setting: a device without that right is refused outright.
      if (result === null) return "forbidden";
      return result.ok ? null : (result.reason ?? "unavailable");
    },
    scan: async (paths) => {
      const result = await scan({ environmentId, input: { projectId, paths: [...paths] } });
      return result._tag === "Success" && result.value.ok ? result.value.files : null;
    },
    found: async (file) => {
      const result = await found({ environmentId, input: { file } });
      return result._tag === "Success" && result.value.ok ? result.value.layer : null;
    },
    update: async (file, changes) => {
      const result = await update({ environmentId, input: { file, changes: [...changes] } });
      return result._tag === "Success" && result.value.ok ? result.value.layer : null;
    },
  };
}

/**
 * Whether a message about to be sent from the phone stops for the person first: it does when it
 * gives the AI files the chat has not given it before, in a folder that asks for the stop.
 * Answers with what to show, or null to send. A computer that does not answer is not waited
 * for: it checks every file itself and keeps its folder's own rule.
 */
export function useReviewStopCheck(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  readonly mode: ChatPrivacyMode | undefined;
}): (draft: {
  readonly text: string;
  readonly attachments: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly uploadedAttachmentId?: string | undefined;
  }>;
}) => Promise<ReviewStopRequest | null> {
  const status = useChatCopyStatus(input.threadRef);
  const list = useAtomCommand(serverEnvironment.listDeidentifyWorkspace, { reportFailure: false });
  return async (draft) => {
    // An unmasked chat is sent as written: nothing in it waits for a review.
    if (input.mode === "unmasked") return null;
    const items = newlyGivenOf({ status, prompt: draft.text, addedSinceSend: [] });
    if (items.length === 0 && draft.attachments.length === 0) return null;
    const listing = await list({
      environmentId: input.environmentId,
      input: { projectId: input.projectId },
    });
    if (listing._tag !== "Success" || !listing.value.ok) return null;
    const kind = reviewStopOf(listing.value.policy);
    if (kind === "off") return null;
    return {
      environmentId: input.environmentId,
      projectId: input.projectId,
      kind,
      mode: input.mode === "redacted" ? "redact" : "mask",
      items,
      attachments: draft.attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        ref:
          attachment.uploadedAttachmentId === undefined
            ? null
            : {
                kind: "attachment",
                projectId: input.projectId,
                attachmentId: attachment.uploadedAttachmentId,
                name: attachment.name,
              },
      })),
      files: listing.value.files,
    };
  };
}
