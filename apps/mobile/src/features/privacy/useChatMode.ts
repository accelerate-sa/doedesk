import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { toolConfinementOf, UNMASKED_CONSENT } from "@t3tools/client-runtime/state/chat-copy";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type ChatMaskingState,
  chatMaskingState,
  type ChatModeControl,
  chatModeControl,
  refusedForSealedFiles,
  UNMASKED_SEALED_TEXT,
} from "@t3tools/client-runtime/state/thread-privacy";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type ChatPrivacyMode,
  type EnvironmentId,
  type PrivacyStatus,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useContext } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useThreadShell } from "../../state/entities";
import {
  draftChatModeAtom,
  usePrivacyActions,
  usePrivacyStatus,
  useSealedListing,
} from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { newChatPrivacyMode, sealedFolderOf, startingChatMode } from "./privacy.logic";

export interface ChatMode {
  /** The chat's own mode, or for a chat not sent yet the one it will start in. */
  readonly mode: ChatPrivacyMode;
  /** The privacy status of the computer the chat runs on. Null while it has not answered. */
  readonly status: PrivacyStatus | null;
  readonly control: ChatModeControl;
  /** What can be said about the chat's protection. Null when nothing is known. */
  readonly state: ChatMaskingState | null;
  /** The chat's folder has sealed files or sealed folders: Unmasked is not sent there. */
  readonly sealedFolder: boolean;
  /** Whether this device may change the mode at all. */
  readonly canChoose: boolean;
  /** For a chat not sent yet: the mode to create it with. Undefined leaves it to the computer. */
  readonly newChatMode: ChatPrivacyMode | undefined;
  readonly choose: (mode: ChatPrivacyMode) => void;
  /**
   * Switches the chat to Masked or Redacted, which every folder allows, without a question:
   * the step before a file is sealed from an Unmasked chat. Resolves true once it is switched.
   */
  readonly switchTo: (mode: "masked" | "redacted") => Promise<boolean>;
}

/**
 * One chat's mode and what the person can do about it from the phone. The computer the chat
 * runs on holds the mode and carries it out; the phone asks it to change. A chat not sent yet
 * shows the mode it will start in, which the person can change before sending.
 */
export function useChatMode(input: {
  /** Null while no computer is chosen: nothing is asked and nothing can be changed. */
  readonly environmentId: EnvironmentId | null;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  /** The chat's folder. Null when it is not known yet. */
  readonly projectId: string | null;
  /** The draft whose choice is kept, for a chat that has not been sent yet. */
  readonly draftKey: string | null;
  /** The AI tool the chat uses, as its computer reports it. */
  readonly provider: ServerProvider | undefined;
}): ChatMode {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const { environmentId, threadRef, projectId, draftKey } = input;
  const { status } = usePrivacyStatus(environmentId);
  const mayChangeSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // A folder's list is read only on a computer that holds sealed files, by a device trusted
  // with that computer's settings.
  const listing = useSealedListing(
    mayChangeSettings &&
      status !== null &&
      (status.sealedDocuments ?? 0) + (status.sealedFolders ?? 0) > 0
      ? environmentId
      : null,
    projectId,
  );
  const sealedFolder = sealedFolderOf(status, listing);
  const shell = useThreadShell(threadRef);
  const chosen = useAtomValue(draftChatModeAtom(draftKey ?? ""));
  const mode: ChatPrivacyMode =
    threadRef === null
      ? (chosen ?? startingChatMode(status, sealedFolder))
      : (shell?.privacyMode ?? "masked");
  const confinement = toolConfinementOf(input.provider);
  const control = chatModeControl({ status, confinement, mode, sealedFolder });
  const state = chatMaskingState({
    status,
    confinement,
    turns: [],
    sealed: 0,
    mode,
    sealedFolder,
  });
  const setThreadMode = useAtomCommand(threadEnvironment.setPrivacyMode, {
    reportFailure: false,
  });
  const actions = usePrivacyActions(environmentId);

  const refuseUnmasked = () =>
    Dialog.alert(gt("Unmasked mode is unavailable in this folder"), m(UNMASKED_SEALED_TEXT));

  const apply = async (next: ChatPrivacyMode) => {
    // Kept as the mode the next new chat starts in, on the computer that sends it.
    if (mayChangeSettings) void actions.setPreference({ kind: "chatMode", mode: next });
    if (threadRef === null) {
      if (draftKey !== null) registry.set(draftChatModeAtom(draftKey), next);
      return true;
    }
    const result = await setThreadMode({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, privacyMode: next },
    });
    if (result._tag !== "Failure") return true;
    const failure = squashAtomCommandFailure(result);
    if (refusedForSealedFiles(failure)) refuseUnmasked();
    else {
      Dialog.alert(
        gt("The mode could not be changed"),
        errorDisplayMessage(failure, m) ?? gt("An error occurred."),
      );
    }
    return false;
  };

  const choose = (next: ChatPrivacyMode) => {
    if (next === mode) return;
    if (next === "unmasked" && sealedFolder) {
      refuseUnmasked();
      return;
    }
    // Asked once where the computer keeps that it was read; every time where that is not known.
    if (next === "unmasked" && status?.unmaskedWarningRead !== true) {
      Dialog.confirm({
        title: gt("Send this chat unmasked?"),
        message: m(UNMASKED_CONSENT),
        cancelText: gt("Keep it masked"),
        confirmText: gt("Switch to Unmasked"),
        destructive: true,
        onConfirm: () => {
          if (mayChangeSettings) void actions.setPreference({ kind: "unmaskedWarningRead" });
          void apply("unmasked");
        },
      });
      return;
    }
    void apply(next);
  };

  return {
    mode,
    status,
    control,
    state,
    sealedFolder,
    canChoose:
      canOperate &&
      (control.kind === "choose" || (control.kind === "readOnly" && threadRef !== null)),
    newChatMode: newChatPrivacyMode({ status, chosen, sealedFolder }),
    choose,
    switchTo: apply,
  };
}
