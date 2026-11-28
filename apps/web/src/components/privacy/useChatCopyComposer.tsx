import {
  appliableChanges,
  chatFilesOf,
  copyRefusalSentence,
  firstMessageIsEmptyHanded,
  folderEntriesForMessage,
  type HeldAction,
  type HeldChange,
  heldChangesOf,
  notConfinableSentence,
  settledSentence,
  type ToolConfinement,
} from "@t3tools/client-runtime/state/chat-copy";
import {
  type ChatModeControl,
  sendHeldByConfinement,
} from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  EnvironmentId,
  PrivacyStatus,
  ProviderDriverKind,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { collectComposerInlineTokens } from "@t3tools/shared/composerInlineTokens";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  FileClockIcon,
  FileQuestionIcon,
  FilesIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { providerWords, resolveProviderWords } from "~/doedesk/providerConnections";
import { useStableCallback } from "~/hooks/useStableCallback";
import { fileNameInText } from "~/lib/fileNameText";
import {
  clearOpenChatFiles,
  clearSettledHere,
  setEmptyHandedAsked,
  setOpenChatFiles,
  useChatCopyActions,
  useChatCopyStatus,
  useEmptyHandedAskedFor,
  useSettledHereFor,
} from "~/privacy/chatCopy";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { ChatFilesDialog, type PendingChatFile } from "./ChatFilesDialog";
import { HeldChangesList } from "./HeldChanges";

/**
 * Everything the message box shows of a chat's de-identified copy: the control that opens the
 * list of files, the check a message passes before it is sent, and the notices above the box
 * (nothing given yet, changes waiting for the person, a tool that cannot be de-identified).
 */
export function useChatCopyComposer(input: {
  readonly environmentId: EnvironmentId;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  /** Names the chat before and after it is sent, for what is remembered about it here. */
  readonly chatKey: string;
  /** The chat's folder on the computer it runs on. */
  readonly cwd: string | null;
  /** The mode a message would be sent in. */
  readonly mode: ChatPrivacyMode;
  readonly control: ChatModeControl;
  /** The privacy status of the computer the chat runs on. Null when it is not known here. */
  readonly status: PrivacyStatus | null;
  readonly confinement: ToolConfinement;
  /** The driver kind of the AI tool the chat uses now. */
  readonly driver: ProviderDriverKind;
  /** No message of this chat has been sent yet. */
  readonly firstMessage: boolean;
  readonly prompt: string;
  readonly attachments: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** False where this connection may only read the chat. */
  readonly canOperate: boolean;
  /** Names files in the message being written. False when it could not. */
  readonly onAddToMessage: (paths: ReadonlyArray<string>) => boolean;
  /** Sends the message as it stands, past the check. */
  readonly onSendAnyway: () => void;
  readonly onSendUnmasked: () => void;
  /** Opens the list of AI tools. Null where the tool cannot be changed. */
  readonly onChooseTool: (() => void) | null;
}): {
  /** The chat is Masked or Redacted and de-identification is on: its AI works on a copy. */
  readonly deidentified: boolean;
  readonly bannerItems: ReadonlyArray<ComposerBannerStackItem>;
  /** Call before sending. False: the message is not sent, and a notice says why. */
  readonly guardSend: () => boolean;
  readonly openFiles: () => void;
  /** The control beside the privacy control. Null where the chat has no list of files. */
  readonly filesControl: ReactNode;
  readonly dialog: ReactNode;
} {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, threadRef, chatKey, cwd, mode, confinement } = input;
  const copyStatus = useChatCopyStatus(threadRef);
  const actions = useChatCopyActions(threadRef);
  const settledHere = useSettledHereFor(threadRef);
  const asked = useEmptyHandedAskedFor(chatKey);
  const [filesOpen, setFilesOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filesProblem, setFilesProblem] = useState<string | null>(null);
  const [heldProblem, setHeldProblem] = useState<string | null>(null);

  const deidentified = mode !== "unmasked" && input.status?.mode !== "off";
  const files = copyStatus === null ? null : chatFilesOf(copyStatus);
  // The copy exists once a message has gone: until then files go with the message itself.
  const live = files !== null && files.active;
  const held = copyStatus === null ? [] : heldChangesOf(copyStatus);
  const canChange = input.canOperate && (threadRef === null || actions.allowed);

  // The folder's own entries: whether it has files at all, and what "the whole folder" names.
  const top = useEnvironmentQuery(
    deidentified && !live && cwd !== null
      ? projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath: "" } })
      : null,
    resolve,
  );
  const topEntries =
    top.data === null ? null : folderEntriesForMessage(top.data.entries, top.data.truncated);

  const mentions = collectComposerInlineTokens(`${input.prompt} `).flatMap((token) =>
    token.type === "mention" ? [token.value] : [],
  );
  const pending: ReadonlyArray<PendingChatFile> = [
    ...mentions.map((path) => ({
      key: `mention:${path}`,
      name: fileBasename(path),
      kind: "mention" as const,
    })),
    ...input.attachments.map((attachment) => ({
      key: `attachment:${attachment.id}`,
      name: attachment.name,
      kind: "attachment" as const,
    })),
  ];
  const emptyHanded = (acknowledged: boolean) =>
    firstMessageIsEmptyHanded({
      mode: deidentified ? mode : "unmasked",
      firstMessage: input.firstMessage,
      folderHasFiles: topEntries !== null && topEntries.paths.length > 0,
      prompt: input.prompt,
      attachments: input.attachments.length,
      chatHasFiles: files !== null && !files.empty,
      acknowledged,
    });
  const heldByConfinement = sendHeldByConfinement({ status: input.status, confinement, mode });

  const openFiles = () => {
    setFilesProblem(null);
    setFilesOpen(true);
  };
  const openFilesStable = useStableCallback(openFiles);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the command palette, outside this tree, how to open the list of the chat on screen
  useEffect(() => {
    if (!deidentified) return;
    setOpenChatFiles({ open: openFilesStable });
    return () => clearOpenChatFiles(openFilesStable);
  }, [deidentified, openFilesStable]);

  const change = async (run: () => ReturnType<typeof actions.add>) => {
    setBusy(true);
    setFilesProblem(null);
    const outcome = await run();
    setBusy(false);
    if (!outcome.ok) setFilesProblem(copyRefusalSentence(outcome.failure, resolve));
  };
  const add = (paths: ReadonlyArray<string>) => {
    if (live) {
      void change(() => actions.add(paths));
      return;
    }
    setFilesProblem(
      input.onAddToMessage(paths) ? null : gt("The file could not be added to your message."),
    );
  };
  const addWholeFolder = () => {
    if (live) {
      void change(() => actions.add(["."]));
      return;
    }
    if (topEntries === null) return;
    if (topEntries.tooMany) {
      setFilesProblem(
        gt(
          "This folder holds too much to name in one message. Add the files you need now, or send your message and then add the whole folder here.",
        ),
      );
      setFilesOpen(true);
      return;
    }
    add(topEntries.paths);
  };
  const settle = async (changes: ReadonlyArray<HeldChange>, action: HeldAction) => {
    setHeldProblem(null);
    const outcome = await actions.settle(changes, action);
    if (!outcome.ok) {
      setHeldProblem(copyRefusalSentence(outcome.failure, resolve));
      return;
    }
    // Asked for and not done: the row now says why it waits, and this says it was not done.
    if (outcome.stillWaiting.length > 0) {
      setHeldProblem(
        gt(
          "{count, plural, one {{count} change was not made: something changed in your folder since. It is still waiting, and now says why.} other {{count} changes were not made: something changed in your folder since. They are still waiting, and now say why.}}",
          { count: outcome.stillWaiting.length },
        ),
      );
    }
  };

  const guardSend = () => {
    if (heldByConfinement) return false;
    if (emptyHanded(asked)) {
      setEmptyHandedAsked(chatKey, true);
      return false;
    }
    return true;
  };

  const bannerItems: Array<ComposerBannerStackItem> = [];
  if (heldByConfinement && confinement.kind === "notConfinable") {
    const canUnmask =
      input.canOperate &&
      (input.control.kind === "choose" ||
        (input.control.kind === "readOnly" && threadRef !== null));
    bannerItems.push({
      id: "privacy-cannot-confine",
      variant: "warning",
      icon: <ShieldAlertIcon />,
      title: notConfinableSentence(
        confinement,
        resolveProviderWords(
          providerWords(input.driver, providerClients.get(input.driver)?.label ?? input.driver),
          resolve,
        ).tool,
        resolve,
      ),
      description: gt("Your message is not sent. Choose another AI tool, or send it Unmasked."),
      actions:
        input.onChooseTool === null && !canUnmask ? undefined : (
          <>
            {input.onChooseTool === null ? null : (
              <Button size="xs" variant="ghost" onClick={input.onChooseTool}>
                {gt("Choose another AI tool")}
              </Button>
            )}
            {canUnmask ? (
              <Button size="xs" variant="ghost" onClick={input.onSendUnmasked}>
                {gt("Send this chat Unmasked")}
              </Button>
            ) : null}
          </>
        ),
    });
  } else if (asked && emptyHanded(false)) {
    bannerItems.push({
      id: "privacy-no-files",
      variant: "info",
      icon: <FileQuestionIcon />,
      title: gt("Your AI has no files in this chat, so it cannot read this folder's documents."),
      actions: (
        <>
          <Button size="xs" variant="ghost" onClick={openFiles} data-no-files-action="add">
            {gt("Add files")}
          </Button>
          <Button size="xs" variant="ghost" onClick={addWholeFolder} data-no-files-action="folder">
            {gt("Add the whole folder")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={input.onSendAnyway}
            data-no-files-action="send"
          >
            {gt("Send anyway")}
          </Button>
        </>
      ),
    });
  }
  if (held.length > 0 && threadRef !== null) {
    const all = appliableChanges(held);
    bannerItems.push({
      id: "privacy-held-changes",
      variant: "info",
      icon: <FileClockIcon />,
      title: gt(
        "{count, plural, one {{count} change is waiting for you} other {{count} changes are waiting for you}}",
        { count: held.length },
      ),
      description: gt("Nothing in your folder changes until you decide."),
      actions:
        canChange && all.length > 1 ? (
          <Button
            size="xs"
            variant="outline"
            data-held-apply-all
            onClick={() => void settle(all, "apply")}
          >
            {gt("Apply all")}
          </Button>
        ) : undefined,
      children: (
        <div className="flex flex-col gap-1" data-held-changes>
          <HeldChangesList
            held={held}
            threadRef={threadRef}
            canSettle={canChange}
            onSettle={settle}
          />
          {heldProblem === null ? null : (
            <p role="alert" className="text-destructive-foreground text-sm">
              {heldProblem}
            </p>
          )}
        </div>
      ),
    });
  }
  // The server keeps no list of settled changes, so the chat says what this window did itself.
  const settled = settledHere;
  if (settled.length > 0) {
    const sentences = settled.map((entry) => ({
      id: entry.id,
      text: settledSentence(
        entry,
        entry.path === null ? null : fileNameInText(fileBasename(entry.path)),
        resolve,
      ),
    }));
    const [only] = sentences;
    bannerItems.push({
      id: "privacy-held-settled",
      variant: "success",
      icon: <CheckIcon />,
      title:
        sentences.length === 1 && only !== undefined
          ? only.text
          : gt("{count, plural, one {{count} change settled} other {{count} changes settled}}", {
              count: sentences.length,
            }),
      children:
        sentences.length > 1 ? (
          <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto text-start text-muted-foreground text-sm">
            {sentences.map((sentence) => (
              <li key={sentence.id}>{sentence.text}</li>
            ))}
          </ul>
        ) : undefined,
      dismissLabel: gt("Dismiss"),
      onDismiss: () => {
        if (threadRef !== null) clearSettledHere(threadRef);
      },
    });
  }

  const given = (files?.rows.length ?? 0) + (files?.attached ?? 0) + pending.length;
  const filesControl = deidentified ? (
    <ComposerControl
      aria-label={gt(
        "{count, plural, =0 {Files your AI can see in this chat: none} one {Files your AI can see in this chat: {count}} other {Files your AI can see in this chat: {count}}}",
        { count: given },
      )}
      title={gt("Files your AI can see in this chat")}
      data-chat-files-control={given}
      onClick={openFiles}
    >
      <ComposerControlIcon icon={FilesIcon} />
      {given > 0 ? (
        <span data-composer-control-label className="tabular-nums">
          {given}
        </span>
      ) : null}
    </ComposerControl>
  ) : null;

  const dialog = (
    <ChatFilesDialog
      open={filesOpen}
      onOpenChange={setFilesOpen}
      environmentId={environmentId}
      cwd={cwd}
      folderName={cwd === null ? "" : fileBasename(cwd)}
      mode={deidentified ? mode : "unmasked"}
      files={files}
      pending={pending}
      canChange={canChange}
      canRemove={live}
      busy={busy}
      problem={filesProblem}
      onAdd={add}
      onAddWholeFolder={live || topEntries !== null ? addWholeFolder : null}
      onRemove={(path) => void change(() => actions.remove([path]))}
    />
  );

  return { deidentified, bannerItems, guardSend, openFiles, filesControl, dialog };
}
