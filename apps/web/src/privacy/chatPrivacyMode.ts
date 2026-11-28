import { useAtomValue } from "@effect/atom-react";
import {
  chatModeControl,
  type ChatModeControl,
} from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  EnvironmentId,
  PrivacyStatus,
  ProviderDriverKind,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { readPrivacyStatus, setPrivacyPreference, usePrivacyStatus } from "./privacyClient";

/** A choice of Unmasked that waits for the person to read what it means, once. */
interface UnmaskedWarning {
  readonly driver: ProviderDriverKind;
  /** The chat has been sent before, so its earlier messages go out again as written. */
  readonly existingChat: boolean;
  readonly confirm: () => void;
}

const unmaskedWarningAtom = Atom.make<UnmaskedWarning | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("privacy:unmasked-warning"),
);

export const useUnmaskedWarning = (): UnmaskedWarning | null => useAtomValue(unmaskedWarningAtom);

export const closeUnmaskedWarning = (): void => appAtomRegistry.set(unmaskedWarningAtom, null);

/** The mode control of the chat whose composer is on screen, for the command palette. */
interface OpenChatMode {
  readonly control: ChatModeControl;
  readonly choose: (mode: ChatPrivacyMode) => void;
}

const openChatModeAtom = Atom.make<OpenChatMode | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("privacy:open-chat-mode"),
);

export const useOpenChatMode = (): OpenChatMode | null => useAtomValue(openChatModeAtom);

export const setOpenChatMode = (open: OpenChatMode): void =>
  appAtomRegistry.set(openChatModeAtom, open);

/** Forgets the open chat's control when the composer that published it goes away. */
export const clearOpenChatMode = (choose: OpenChatMode["choose"]): void => {
  if (appAtomRegistry.get(openChatModeAtom)?.choose === choose) {
    appAtomRegistry.set(openChatModeAtom, null);
  }
};

/**
 * The mode a chat started now on this environment begins in: the one the person used last on
 * this computer. Undefined for masked, and for an environment whose privacy settings are not
 * known here, where the server starts the chat masked.
 */
export const newChatPrivacyMode = (
  environmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | null,
): ChatPrivacyMode | undefined => {
  if (environmentId !== primaryEnvironmentId) return undefined;
  const mode = readPrivacyStatus()?.lastChatMode;
  return mode === undefined || mode === "masked" ? undefined : mode;
};

/** The status of the computer a chat runs on, or null when that is another computer. */
const statusFor = (
  local: boolean,
  privacy: ReturnType<typeof usePrivacyStatus>,
): PrivacyStatus | null => (local && privacy.kind === "ready" ? privacy.status : null);

/**
 * One chat's mode and what the person can do about it. The thread holds the mode on its server;
 * a chat not sent yet shows the mode the person used last, which is where it will start.
 */
export function useChatPrivacyMode(input: {
  readonly environmentId: EnvironmentId;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  readonly driver: ProviderDriverKind;
}): {
  /** The chat's own mode as stored, whatever its provider can carry out. */
  readonly mode: ChatPrivacyMode;
  readonly control: ChatModeControl;
  readonly choose: (mode: ChatPrivacyMode) => void;
} {
  const { environmentId, threadRef, driver } = input;
  const local = usePrimaryEnvironmentId() === environmentId;
  const status = statusFor(local, usePrivacyStatus());
  const shell = useQuietThreadShell(threadRef);
  const setThreadMode = useOrchestrationCommand(threadEnvironment.setPrivacyMode, {
    reportFailure: true,
  });
  const mode: ChatPrivacyMode =
    shell === null ? (status?.lastChatMode ?? "masked") : (shell.privacyMode ?? "masked");
  const control = chatModeControl({ status, driver, mode });

  const apply = (next: ChatPrivacyMode) => {
    // Kept as the mode the next new chat starts in, on the computer that sends it.
    void setPrivacyPreference({ kind: "chatMode", mode: next });
    if (shell !== null && threadRef !== null) {
      void setThreadMode({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, privacyMode: next },
      });
    }
  };
  const choose = (next: ChatPrivacyMode) => {
    if (control.kind !== "choose" || next === control.mode) return;
    if (next === "unmasked" && status?.unmaskedWarningRead !== true) {
      appAtomRegistry.set(unmaskedWarningAtom, {
        driver,
        existingChat: shell !== null,
        confirm: () => {
          void setPrivacyPreference({ kind: "unmaskedWarningRead" });
          apply(next);
        },
      });
      return;
    }
    apply(next);
  };
  return { mode, control, choose };
}
