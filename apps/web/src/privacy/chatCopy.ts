import { useAtomValue } from "@effect/atom-react";
import {
  type HeldAction,
  type HeldChange,
  settledAndStillWaiting,
  settleRequest,
} from "@t3tools/client-runtime/state/chat-copy";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  ProjectId,
  ScopedThreadRef,
  WorkingCopyHeldPreview,
  WorkingCopyStatus,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { create } from "zustand";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

const NO_STATUS = Atom.make(AsyncResult.initial<WorkingCopyStatus, never>()).pipe(
  Atom.withLabel("privacy:no-chat-copy"),
);

/**
 * What the computer a chat runs on says about the files its AI has, kept current by the
 * server's change stream. Null until it answers. A chat that has not been sent is asked about
 * too: the server keeps what was chosen for it under the id it will be sent with.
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

const NO_PREVIEW = Atom.make(AsyncResult.initial<WorkingCopyHeldPreview, never>()).pipe(
  Atom.withLabel("privacy:no-held-preview"),
);

/** `loading` until the server answers; `failed` when the change is no longer waiting there. */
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

const chatKeyOf = (threadRef: ScopedThreadRef): string =>
  `${threadRef.environmentId}:${threadRef.threadId}`;

/** When this window opened: what was settled before is in the chat's record, not announced. */
const WINDOW_OPENED_AT = new Date().toISOString();

/**
 * Up to when each chat's settled changes were announced in this window. The server keeps the
 * record for every device; this only stops a change being announced again once waved away.
 */
const useSettledSeen = create<{ readonly byChat: Readonly<Record<string, string>> }>(() => ({
  byChat: {},
}));

export const useSettledSeenFor = (threadRef: ScopedThreadRef | null): string =>
  useSettledSeen((state) =>
    threadRef === null
      ? WINDOW_OPENED_AT
      : (state.byChat[chatKeyOf(threadRef)] ?? WINDOW_OPENED_AT),
  );

/** `at`: the time of the newest settled change the person has now been told of. */
export const markSettledSeen = (threadRef: ScopedThreadRef, at: string): void =>
  useSettledSeen.setState((state) => ({
    byChat: { ...state.byChat, [chatKeyOf(threadRef)]: at },
  }));

/**
 * What the person added to a sent chat from its list of files since its last message: the next
 * message gives these to the AI for the first time, so it stops for them once.
 */
const useAddedSinceSend = create<{
  readonly byChat: Readonly<Record<string, ReadonlyArray<string>>>;
}>(() => ({ byChat: {} }));

const NONE_ADDED: ReadonlyArray<string> = [];

export const useAddedSinceSendFor = (threadRef: ScopedThreadRef | null): ReadonlyArray<string> =>
  useAddedSinceSend((state) =>
    threadRef === null ? NONE_ADDED : (state.byChat[chatKeyOf(threadRef)] ?? NONE_ADDED),
  );

export const clearAddedSinceSend = (threadRef: ScopedThreadRef): void =>
  useAddedSinceSend.setState((state) =>
    state.byChat[chatKeyOf(threadRef)] === undefined
      ? state
      : { byChat: { ...state.byChat, [chatKeyOf(threadRef)]: NONE_ADDED } },
  );

export type CopyUpdateOutcome =
  /** `status`: the chat's files and waiting changes as the server left them. */
  | { readonly ok: true; readonly status: WorkingCopyStatus }
  /** `failure`: what the server refused with, for `copyRefusalSentence`. */
  | { readonly ok: false; readonly failure: unknown };

export type SettleOutcome =
  /**
   * `stillWaiting`: changes the server did not carry out and holds again, as when the person's
   * file changed in their folder since the change was listed.
   */
  | { readonly ok: true; readonly stillWaiting: ReadonlyArray<HeldChange> }
  | { readonly ok: false; readonly failure: unknown };

const NOT_SENT = { ok: false, failure: null } as const;

/**
 * Adds to and takes from a chat's files, and settles its waiting changes. `projectId` names the
 * folder of a chat that has not been sent, so files can be chosen for it before its first
 * message; the server ignores it for a chat that exists.
 */
export function useChatCopyActions(
  threadRef: ScopedThreadRef | null,
  projectId: ProjectId | null = null,
): {
  /** False where this connection may only read the chat. */
  readonly allowed: boolean;
  readonly add: (paths: ReadonlyArray<string>) => Promise<CopyUpdateOutcome>;
  readonly remove: (paths: ReadonlyArray<string>) => Promise<CopyUpdateOutcome>;
  readonly settle: (
    changes: ReadonlyArray<HeldChange>,
    action: HeldAction,
  ) => Promise<SettleOutcome>;
} {
  // The failure is said where the person acted, in their language, not as a toast in English.
  const update = useAtomCommand(serverEnvironment.updatePrivacyWorkingCopy, {
    reportFailure: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.updatePrivacyWorkingCopy.permissionAtom(threadRef?.environmentId ?? null),
  );
  const run = async (input: Parameters<typeof update>[0]["input"]): Promise<CopyUpdateOutcome> => {
    if (threadRef === null) return NOT_SENT;
    const result = await update({ environmentId: threadRef.environmentId, input });
    return result._tag === "Success"
      ? { ok: true, status: result.value }
      : { ok: false, failure: squashAtomCommandFailure(result) };
  };
  return {
    allowed: threadRef !== null && allowed,
    add: async (paths) => {
      if (threadRef === null) return NOT_SENT;
      const outcome = await run({
        threadId: threadRef.threadId,
        action: "add",
        paths: [...paths],
        ...(projectId === null ? {} : { projectId }),
      });
      if (outcome.ok) {
        const key = chatKeyOf(threadRef);
        useAddedSinceSend.setState((state) => ({
          byChat: {
            ...state.byChat,
            [key]: [...new Set([...(state.byChat[key] ?? []), ...paths])],
          },
        }));
      }
      return outcome;
    },
    remove: (paths) =>
      threadRef === null
        ? Promise.resolve(NOT_SENT)
        : run({
            threadId: threadRef.threadId,
            action: "remove",
            paths: [...paths],
            ...(projectId === null ? {} : { projectId }),
          }),
    settle: async (changes, action) => {
      if (threadRef === null || changes.length === 0) return NOT_SENT;
      const outcome = await run(
        settleRequest(
          threadRef.threadId,
          changes.map((change) => change.id),
          action,
        ),
      );
      if (!outcome.ok) return outcome;
      // What was done is in the server's record, which every device of the person reads.
      return {
        ok: true,
        stillWaiting: settledAndStillWaiting(changes, outcome.status).stillWaiting,
      };
    },
  };
}

/** The chats where the person was told their AI has no files, and has not yet sent. */
const useEmptyHandedAsked = create<{ readonly asked: ReadonlySet<string> }>(() => ({
  asked: new Set(),
}));

export const useEmptyHandedAskedFor = (chatKey: string): boolean =>
  useEmptyHandedAsked((state) => state.asked.has(chatKey));

export const setEmptyHandedAsked = (chatKey: string, asked: boolean): void =>
  useEmptyHandedAsked.setState((state) => {
    if (state.asked.has(chatKey) === asked) return state;
    const next = new Set(state.asked);
    if (asked) next.add(chatKey);
    else next.delete(chatKey);
    return { asked: next };
  });

/** What the open chat offers the command palette, outside its own tree. */
interface OpenChatFiles {
  readonly open: () => void;
}

const openChatFilesAtom = Atom.make<OpenChatFiles | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("privacy:open-chat-files"),
);

export const useOpenChatFiles = (): OpenChatFiles | null => useAtomValue(openChatFilesAtom);

export const setOpenChatFiles = (open: OpenChatFiles): void =>
  appAtomRegistry.set(openChatFilesAtom, open);

/** The review of the open chat's files and folder, offered to the command palette. */
const openReviewFilesAtom = Atom.make<OpenChatFiles | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("privacy:open-review-files"),
);

export const useOpenReviewFiles = (): OpenChatFiles | null => useAtomValue(openReviewFilesAtom);

export const setOpenReviewFiles = (open: OpenChatFiles): void =>
  appAtomRegistry.set(openReviewFilesAtom, open);

/** Forgets the review when the chat header that published it goes away. */
export const clearOpenReviewFiles = (open: OpenChatFiles["open"]): void => {
  if (appAtomRegistry.get(openReviewFilesAtom)?.open === open) {
    appAtomRegistry.set(openReviewFilesAtom, null);
  }
};

/** Forgets the open chat's list when the composer that published it goes away. */
export const clearOpenChatFiles = (open: OpenChatFiles["open"]): void => {
  if (appAtomRegistry.get(openChatFilesAtom)?.open === open) {
    appAtomRegistry.set(openChatFilesAtom, null);
  }
};
