import { useAtomValue } from "@effect/atom-react";
import {
  type HeldAction,
  type HeldChange,
  outcomeOf,
  type SettledChange,
  settleRequest,
} from "@t3tools/client-runtime/state/chat-copy";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  ScopedThreadRef,
  WorkingCopyHeldPreview,
  WorkingCopyStatus,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { create } from "zustand";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

const NO_STATUS = Atom.make(AsyncResult.initial<WorkingCopyStatus, never>()).pipe(
  Atom.withLabel("privacy:no-chat-copy"),
);

/**
 * What the computer a chat runs on says about the files its AI has, kept current by the
 * server's change stream. Null until it answers, and for a chat that has not been sent.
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

/**
 * How many changes of a chat's AI still wait for the person, asked once of the computer the
 * chat runs on: before the chat is deleted, which discards them. Zero when it cannot say.
 */
export function useWaitingChangeCount(): (threadRef: ScopedThreadRef) => Promise<number> {
  const read = useAtomQueryRunner(serverEnvironment.privacyWorkingCopy, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  return async (threadRef) => {
    const result = await read({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    return result._tag === "Success" ? result.value.held.length : 0;
  };
}

const chatKeyOf = (threadRef: ScopedThreadRef): string =>
  `${threadRef.environmentId}:${threadRef.threadId}`;

/**
 * What this window did with waiting changes, for a server that keeps no such list. Kept for the
 * session: the chat says what was done until the person waves it away.
 */
const useSettledHere = create<{
  readonly byChat: Readonly<Record<string, ReadonlyArray<SettledChange>>>;
}>(() => ({ byChat: {} }));

const NONE_SETTLED: ReadonlyArray<SettledChange> = [];

export const useSettledHereFor = (
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<SettledChange> =>
  useSettledHere((state) =>
    threadRef === null ? NONE_SETTLED : (state.byChat[chatKeyOf(threadRef)] ?? NONE_SETTLED),
  );

export const clearSettledHere = (threadRef: ScopedThreadRef): void =>
  useSettledHere.setState((state) => ({
    byChat: { ...state.byChat, [chatKeyOf(threadRef)]: NONE_SETTLED },
  }));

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

/** Adds to and takes from a chat's files, and settles its waiting changes. */
export function useChatCopyActions(threadRef: ScopedThreadRef | null): {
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
    add: (paths) =>
      threadRef === null
        ? Promise.resolve(NOT_SENT)
        : run({ threadId: threadRef.threadId, action: "add", paths: [...paths] }),
    remove: (paths) =>
      threadRef === null
        ? Promise.resolve(NOT_SENT)
        : run({ threadId: threadRef.threadId, action: "remove", paths: [...paths] }),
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
      // A change the server still holds was not carried out: it waits again, for a new reason.
      const waiting = new Set(outcome.status.held.map((change) => change.id));
      const done = changes.filter((change) => !waiting.has(change.id));
      if (done.length > 0) {
        const key = chatKeyOf(threadRef);
        useSettledHere.setState((state) => ({
          byChat: {
            ...state.byChat,
            [key]: [
              ...(state.byChat[key] ?? []).filter(
                (entry) => !done.some((change) => change.id === entry.id),
              ),
              ...done.map((change): SettledChange => ({
                id: change.id,
                path: change.path,
                outcome: outcomeOf(action),
              })),
            ],
          },
        }));
      }
      return { ok: true, stillWaiting: changes.filter((change) => waiting.has(change.id)) };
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

/** Forgets the open chat's list when the composer that published it goes away. */
export const clearOpenChatFiles = (open: OpenChatFiles["open"]): void => {
  if (appAtomRegistry.get(openChatFilesAtom)?.open === open) {
    appAtomRegistry.set(openChatFilesAtom, null);
  }
};
