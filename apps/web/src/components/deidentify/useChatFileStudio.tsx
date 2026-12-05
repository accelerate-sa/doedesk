import type { DeidentifyFileRef, DeidentifyMode, ScopedThreadRef } from "@t3tools/contracts";
import { type ReactNode, useState } from "react";

import { type DeidentifyClient, liveDeidentifyClient } from "~/privacy/deidentifyClient";
import { useQuietThreadShell } from "~/state/entities";

import { DeidentifyStudioDialog } from "./DeidentifyStudioDialog";
import { useDeidentificationPlace } from "./useDeidentificationOffered";

/**
 * The mode a sent chat's files are de-identified in, where they can be opened for review from
 * this window. Null for an Unmasked chat, a chat not sent yet, and a chat whose files are on
 * another computer or on one where detection is not set up.
 */
export function useChatDeidentifyMode(threadRef: ScopedThreadRef | null): DeidentifyMode | null {
  const place = useDeidentificationPlace(threadRef?.environmentId ?? null);
  const shell = useQuietThreadShell(threadRef);
  if (place !== "here" || shell === null) return null;
  const mode = shell.privacyMode ?? "masked";
  return mode === "unmasked" ? null : mode === "redacted" ? "redact" : "mask";
}

/**
 * The studio for a file of a chat that is already under way: one file opened from where the
 * person met it, such as a sent message or the file's preview.
 */
export function useChatFileStudio(
  threadRef: ScopedThreadRef | null,
  client: DeidentifyClient = liveDeidentifyClient,
): {
  /** Null where this chat's files cannot be reviewed from here. */
  readonly chatMode: DeidentifyMode | null;
  /** `inChat`: the file is in the chat's copy, so the studio follows the chat's mode. */
  readonly review: (file: DeidentifyFileRef, inChat: boolean) => void;
  readonly dialog: ReactNode;
} {
  const chatMode = useChatDeidentifyMode(threadRef);
  const [open, setOpen] = useState<{
    readonly file: DeidentifyFileRef;
    readonly inChat: boolean;
  } | null>(null);
  const review = (file: DeidentifyFileRef, inChat: boolean) => setOpen({ file, inChat });
  const dialog = (
    <DeidentifyStudioDialog
      client={client}
      file={open?.file ?? null}
      onOpenChange={(next) => {
        if (!next) setOpen(null);
      }}
      open={open !== null}
      {...(open?.inChat === true && chatMode !== null ? { chatMode, inChatCopy: true } : {})}
    />
  );
  return { chatMode, review, dialog };
}
