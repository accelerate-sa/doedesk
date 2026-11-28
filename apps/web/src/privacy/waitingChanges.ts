import { deleteDiscardsWaitingSentence } from "@t3tools/client-runtime/state/chat-copy";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { m } from "../i18n/messages";
import { serverEnvironment } from "../state/server";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

/**
 * Before chats are deleted: what to say when changes of their AI still wait for the person,
 * since deleting discards them. Asked once of the computer each chat runs on, after the usual
 * confirmation so that one stays instant. Null when nothing waits, or the computer cannot say.
 */
export function useWaitingChangesWarning(): (
  threadRefs: ReadonlyArray<ScopedThreadRef>,
) => Promise<string | null> {
  const read = useAtomQueryRunner(serverEnvironment.privacyWorkingCopy, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  return async (threadRefs) => {
    const counts = await Promise.all(
      threadRefs.map(async (threadRef) => {
        const result = await read({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        });
        return result._tag === "Success" ? result.value.held.length : 0;
      }),
    );
    const waiting = counts.reduce((total, held) => total + held, 0);
    return waiting === 0 ? null : deleteDiscardsWaitingSentence(waiting, m);
  };
}
