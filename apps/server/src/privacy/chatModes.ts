import type { ChatPrivacyMode } from "@t3tools/contracts";

/** Most protective first: where two chats answer to one name, the request takes the first. */
const PROTECTION: ReadonlyArray<ChatPrivacyMode> = ["masked", "redacted", "unmasked"];

/**
 * Which chat a model request belongs to, and that chat's mode, for the gateway to ask on every
 * request. It holds what the server has seen since it started. A request it cannot place gets no
 * answer, and the gateway masks it.
 */
export interface ChatModes {
  readonly setMode: (threadId: string, mode: ChatPrivacyMode) => void;
  /** The names the provider's program gives the chat's conversations. */
  readonly name: (threadId: string, sessions: ReadonlyArray<string>) => void;
  readonly knows: (threadId: string) => boolean;
  readonly modeOf: (sessions: ReadonlyArray<string>) => ChatPrivacyMode | undefined;
  readonly clear: () => void;
}

export const makeChatModes = (): ChatModes => {
  const modes = new Map<string, ChatPrivacyMode>();
  const threads = new Map<string, string>();
  return {
    setMode: (threadId, mode) => void modes.set(threadId, mode),
    name: (threadId, sessions) => {
      for (const session of sessions) if (session !== "") threads.set(session, threadId);
    },
    knows: (threadId) => modes.has(threadId),
    modeOf: (sessions) => {
      const named = new Set(
        sessions.flatMap((session) => {
          const threadId = threads.get(session);
          return threadId === undefined ? [] : [threadId];
        }),
      );
      if (named.size === 0) return undefined;
      // A chat with a name and no known mode is masked, like any chat nobody chose a mode for.
      const found = [...named].map((threadId) => modes.get(threadId) ?? "masked");
      return PROTECTION.find((mode) => found.includes(mode));
    },
    clear: () => {
      modes.clear();
      threads.clear();
    },
  };
};
