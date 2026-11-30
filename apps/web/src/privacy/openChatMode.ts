import { useAtomValue } from "@effect/atom-react";
import type { ChatModeControl } from "@t3tools/client-runtime/state/thread-privacy";
import type { ChatPrivacyMode } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

/** The mode control of the chat whose composer is on screen, for the command palette. */
interface OpenChatMode {
  readonly control: ChatModeControl;
  readonly choose: (mode: ChatPrivacyMode) => void;
  /** Set while the chat is Unmasked and can be switched here: a seal from it switches it first. */
  readonly leaveUnmasked?: ((next: "masked" | "redacted") => Promise<boolean>) | undefined;
}

const openChatModeAtom = Atom.make<OpenChatMode | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("privacy:open-chat-mode"),
);

export const useOpenChatMode = (): OpenChatMode | null => useAtomValue(openChatModeAtom);

/** The open chat's control, outside React: what a seal asked from that chat reads. */
export const readOpenChatMode = (): OpenChatMode | null => appAtomRegistry.get(openChatModeAtom);

export const setOpenChatMode = (open: OpenChatMode): void =>
  appAtomRegistry.set(openChatModeAtom, open);

/** Forgets the open chat's control when the composer that published it goes away. */
export const clearOpenChatMode = (choose: OpenChatMode["choose"]): void => {
  if (appAtomRegistry.get(openChatModeAtom)?.choose === choose) {
    appAtomRegistry.set(openChatModeAtom, null);
  }
};
