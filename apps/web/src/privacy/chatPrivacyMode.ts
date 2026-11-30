import { useAtomValue } from "@effect/atom-react";
import type { ToolConfinement } from "@t3tools/client-runtime/state/chat-copy";
import {
  chatModeControl,
  type ChatModeControl,
  folderHasSealed,
  holdsSealed,
  UNMASKED_SEALED_TEXT,
} from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  EnvironmentId,
  PrivacyStatus,
  ProviderDriverKind,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import {
  readPrivacyStatus,
  readSealedListing,
  setPrivacyPreference,
  usePrivacyStatus,
  useSealedDocuments,
} from "./privacyClient";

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

/**
 * The mode a chat started now on this environment begins in: the one the person used last on
 * this computer, but never Unmasked in a folder that has sealed files. Undefined for masked, and
 * for an environment whose privacy settings are not known here, where the server starts the
 * chat masked. The server also starts it masked in a folder with sealed files.
 */
export const newChatPrivacyMode = (
  environmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | null,
  projectId: string | null,
): ChatPrivacyMode | undefined => {
  if (environmentId !== primaryEnvironmentId) return undefined;
  const status = readPrivacyStatus();
  const mode = status?.lastChatMode;
  if (mode === undefined || mode === "masked") return undefined;
  const sealed =
    mode === "unmasked" &&
    projectId !== null &&
    holdsSealed(status) &&
    folderHasSealed(readSealedListing(projectId));
  return sealed ? undefined : mode;
};

/** The status of the computer a chat runs on, or null when that is another computer. */
const statusFor = (
  local: boolean,
  privacy: ReturnType<typeof usePrivacyStatus>,
): PrivacyStatus | null => (local && privacy.kind === "ready" ? privacy.status : null);

/**
 * Whether a folder on this computer has sealed files or sealed folders, where only Masked and
 * Redacted chats run. False for a folder on another computer, whose own server decides.
 */
function useSealedFolder(status: PrivacyStatus | null, projectId: string | null): boolean {
  return folderHasSealed(useSealedDocuments(holdsSealed(status) ? projectId : null));
}

/** The mode a chat starts in: the person's last, or masked where Unmasked cannot be had. */
const startingMode = (status: PrivacyStatus | null, sealedFolder: boolean): ChatPrivacyMode => {
  const last = status?.lastChatMode ?? "masked";
  return last === "unmasked" && sealedFolder ? "masked" : last;
};

/**
 * Whether a chat started now on this environment works on a de-identified copy: it starts in
 * the mode the person used last, masked on a computer whose settings are not known here and in
 * a folder that has sealed files.
 */
export function useNewChatWorksOnCopy(
  environmentId: EnvironmentId | null,
  projectId: string | null,
): boolean {
  const local = usePrimaryEnvironmentId() === environmentId;
  const status = statusFor(local, usePrivacyStatus());
  const sealedFolder = useSealedFolder(status, projectId);
  if (environmentId === null) return false;
  if (status === null) return !local;
  return status.mode !== "off" && startingMode(status, sealedFolder) !== "unmasked";
}

/** Says why Unmasked cannot be chosen in this folder. */
const refuseUnmasked = (): void => {
  toastManager.add({ type: "warning", title: m(UNMASKED_SEALED_TEXT) });
};

/**
 * One chat's mode and what the person can do about it. The thread holds the mode on its server;
 * a chat not sent yet shows the mode it will start in.
 */
export function useChatPrivacyMode(input: {
  readonly environmentId: EnvironmentId;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  /** The chat's folder. Null when it is not known yet. */
  readonly projectId: string | null;
  readonly driver: ProviderDriverKind;
  /** Whether the computer the chat runs on can de-identify the AI tool it uses now. */
  readonly confinement: ToolConfinement;
}): {
  /** The chat's own mode as stored. */
  readonly mode: ChatPrivacyMode;
  /** The privacy status of the computer the chat runs on. Null when that is another computer. */
  readonly status: PrivacyStatus | null;
  readonly control: ChatModeControl;
  /** The chat's folder has sealed files or sealed folders: Unmasked is not sent there. */
  readonly sealedFolder: boolean;
  readonly choose: (mode: ChatPrivacyMode) => void;
  /**
   * Sends this chat unmasked, after the person has read what that means. For a chat on another
   * computer too, where the control only shows the mode: there the question is put every time,
   * since this app cannot know it was read.
   */
  readonly sendUnmasked: () => void;
  /**
   * Switches an Unmasked chat to Masked or Redacted, which every folder allows: from the notice
   * of a folder with sealed files, and before sealing a file from the chat. Resolves true once
   * the chat is switched. Undefined when the chat is not Unmasked or cannot be switched here.
   */
  readonly leaveUnmasked: ((next: "masked" | "redacted") => Promise<boolean>) | undefined;
} {
  const { environmentId, threadRef, projectId, driver, confinement } = input;
  const local = usePrimaryEnvironmentId() === environmentId;
  const status = statusFor(local, usePrivacyStatus());
  const sealedFolder = useSealedFolder(status, projectId);
  const shell = useQuietThreadShell(threadRef);
  const setThreadMode = useOrchestrationCommand(threadEnvironment.setPrivacyMode, {
    reportFailure: true,
  });
  const mode: ChatPrivacyMode =
    shell === null ? startingMode(status, sealedFolder) : (shell.privacyMode ?? "masked");
  const control = chatModeControl({ status, confinement, mode, sealedFolder });

  const apply = async (next: ChatPrivacyMode): Promise<boolean> => {
    // Kept as the mode the next new chat starts in, on the computer that sends it.
    if (local) void setPrivacyPreference({ kind: "chatMode", mode: next });
    if (shell === null || threadRef === null) return true;
    const result = await setThreadMode({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, privacyMode: next },
    });
    return AsyncResult.isSuccess(result);
  };
  const askThenUnmask = () =>
    appAtomRegistry.set(unmaskedWarningAtom, {
      driver,
      existingChat: shell !== null,
      confirm: () => {
        if (local) void setPrivacyPreference({ kind: "unmaskedWarningRead" });
        void apply("unmasked");
      },
    });
  const choose = (next: ChatPrivacyMode) => {
    if (control.kind !== "choose" || next === control.mode) return;
    if (next === "unmasked" && control.sealed) {
      refuseUnmasked();
      return;
    }
    if (next === "unmasked" && status?.unmaskedWarningRead !== true) {
      askThenUnmask();
      return;
    }
    void apply(next);
  };
  const sendUnmasked = () => {
    if (control.kind === "choose") choose("unmasked");
    // On another computer only a chat that exists there has a mode to change.
    else if (control.kind === "readOnly" && shell !== null && mode !== "unmasked") askThenUnmask();
  };
  const leaveUnmasked =
    mode === "unmasked" &&
    (control.kind === "choose" || (control.kind === "readOnly" && shell !== null))
      ? (next: "masked" | "redacted") => apply(next)
      : undefined;
  return { mode, status, control, sealedFolder, choose, sendUnmasked, leaveUnmasked };
}
