import { useAtomValue } from "@effect/atom-react";
import {
  type ConfinementRefusal,
  type HeldAction,
  type HeldChange,
  settledAndStillWaiting,
  settleRequest,
} from "@t3tools/client-runtime/state/chat-copy";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  ScopedThreadRef,
  WorkingCopyHeldPreview,
  WorkingCopyStatus,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "./server";
import { environmentThreadDetails } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const NO_STATUS = Atom.make(AsyncResult.initial<WorkingCopyStatus, never>()).pipe(
  Atom.withLabel("mobile:no-chat-copy"),
);
const NO_PREVIEW = Atom.make(AsyncResult.initial<WorkingCopyHeldPreview, never>()).pipe(
  Atom.withLabel("mobile:no-held-preview"),
);
const NO_REFUSAL = Atom.make<ConfinementRefusal | null>(null).pipe(
  Atom.withLabel("mobile:no-confinement-refusal"),
);

/**
 * What the computer a chat runs on says about the files its AI has and the changes that wait,
 * kept current by that computer's change stream. Null until it answers.
 */
export function useChatCopyStatus(threadRef: ScopedThreadRef | null): WorkingCopyStatus | null {
  const result = useAtomValue(
    threadRef === null
      ? NO_STATUS
      : serverEnvironment.privacyWorkingCopy({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }),
  );
  return AsyncResult.getOrElse(result, () => null);
}

export type HeldPreviewState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "shown"; readonly preview: WorkingCopyHeldPreview };

/** What a waiting change would do to its file. Asked of the server only while `id` is given. */
export function useHeldPreview(
  threadRef: ScopedThreadRef | null,
  id: string | null,
): HeldPreviewState {
  const result = useAtomValue(
    threadRef === null || id === null
      ? NO_PREVIEW
      : serverEnvironment.privacyWorkingCopyHeldPreview({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, id },
        }),
  );
  if (AsyncResult.isSuccess(result)) return { kind: "shown", preview: result.value };
  return AsyncResult.isFailure(result) ? { kind: "failed" } : { kind: "loading" };
}

/** The server's refusal of a chat's latest turn because its AI tool cannot be de-identified. */
export function useThreadConfinementRefusal(
  threadRef: ScopedThreadRef | null,
): ConfinementRefusal | null {
  return useAtomValue(
    threadRef === null ? NO_REFUSAL : environmentThreadDetails.confinementRefusalAtom(threadRef),
  );
}

const NO_SEALED_REFUSAL = Atom.make(false).pipe(Atom.withLabel("mobile-no-sealed-refusal"));

/** Whether the server refused a chat's latest turn as Unmasked in a folder with sealed files. */
export function useThreadSealedRefusal(threadRef: ScopedThreadRef | null): boolean {
  return useAtomValue(
    threadRef === null ? NO_SEALED_REFUSAL : environmentThreadDetails.sealedRefusalAtom(threadRef),
  );
}

export type SettleOutcome =
  /** `done`: carried out. `stillWaiting`: held again by the server, for a new reason. */
  | {
      readonly ok: true;
      readonly done: ReadonlyArray<HeldChange>;
      readonly stillWaiting: ReadonlyArray<HeldChange>;
    }
  /** `failure`: what the server refused with, for `copyRefusalSentence`. */
  | { readonly ok: false; readonly failure: unknown };

/** Settles a chat's waiting changes from this device. */
export function useSettleHeldChanges(threadRef: ScopedThreadRef): {
  /** False where this connection may only read the chat. */
  readonly allowed: boolean;
  readonly settle: (
    changes: ReadonlyArray<HeldChange>,
    action: HeldAction,
  ) => Promise<SettleOutcome>;
} {
  // The failure is said where the person acted, in their language.
  const update = useAtomCommand(serverEnvironment.updatePrivacyWorkingCopy, {
    reportFailure: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.updatePrivacyWorkingCopy.permissionAtom(threadRef.environmentId),
  );
  return {
    allowed,
    settle: async (changes, action) => {
      const result = await update({
        environmentId: threadRef.environmentId,
        input: settleRequest(
          threadRef.threadId,
          changes.map((change) => change.id),
          action,
        ),
      });
      return result._tag === "Success"
        ? { ok: true, ...settledAndStillWaiting(changes, result.value) }
        : { ok: false, failure: squashAtomCommandFailure(result) };
    },
  };
}

export type FilesUpdateOutcome =
  | { readonly ok: true }
  /** `failure`: what the computer refused with, for `copyRefusalSentence`. */
  | { readonly ok: false; readonly failure: unknown };

/** Gives a chat files of its folder, or takes them back, from this device. */
export function useChatFilesUpdate(threadRef: ScopedThreadRef): {
  /** False where this connection may only read the chat. */
  readonly allowed: boolean;
  readonly add: (paths: ReadonlyArray<string>) => Promise<FilesUpdateOutcome>;
  readonly remove: (paths: ReadonlyArray<string>) => Promise<FilesUpdateOutcome>;
} {
  // The failure is said where the person acted, in their language.
  const update = useAtomCommand(serverEnvironment.updatePrivacyWorkingCopy, {
    reportFailure: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.updatePrivacyWorkingCopy.permissionAtom(threadRef.environmentId),
  );
  const change = async (
    action: "add" | "remove",
    paths: ReadonlyArray<string>,
  ): Promise<FilesUpdateOutcome> => {
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, action, paths: [...paths] },
    });
    return result._tag === "Success"
      ? { ok: true }
      : { ok: false, failure: squashAtomCommandFailure(result) };
  };
  return {
    allowed,
    add: (paths) => change("add", paths),
    remove: (paths) => change("remove", paths),
  };
}
