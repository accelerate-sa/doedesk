import {
  appliableChanges,
  checkSentence,
  KEEP_WAITING,
  TRY_LATER,
  chatFilesOf,
  copyRefusalSentence,
  filesGivenCount,
  firstMessageIsEmptyHanded,
  type HeldAction,
  type HeldChange,
  heldChangesOf,
  type NewlyGiven,
  newlyGivenOf,
  notConfinableSentence,
  notMadeSentence,
  settledChangesOf,
  settledSentence,
  settledSince,
  type ToolConfinement,
} from "@t3tools/client-runtime/state/chat-copy";
import {
  type ChatModeControl,
  sendHeldByConfinement,
  sendHeldBySealing,
  UNMASKED_SEALED_TEXT,
} from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  DeidentifyFileRef,
  EnvironmentId,
  PrivacyStatus,
  ProjectId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { collectComposerInlineTokens } from "@t3tools/shared/composerInlineTokens";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  CheckIcon,
  FileClockIcon,
  FileQuestionIcon,
  FilesIcon,
  FolderOpenIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { fileNameInText } from "~/lib/fileNameText";
import {
  clearAddedSinceSend,
  clearOpenChatFiles,
  markSettledSeen,
  setEmptyHandedAsked,
  setOpenChatFiles,
  useAddedSinceSendFor,
  useChatCopyActions,
  useChatCopyStatus,
  useEmptyHandedAskedFor,
  useSettledSeenFor,
} from "~/privacy/chatCopy";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";
import { DeidentifyStudioDialog } from "../deidentify/DeidentifyStudioDialog";
import { Button } from "../ui/button";
import { ChatFilesDialog, type PendingChatFile, type SettledRecordRow } from "./ChatFilesDialog";
import { HeldChangesList } from "./HeldChanges";

/**
 * Everything the message box shows of a chat's de-identified copy: the control that opens the
 * list of files, the check a message passes before it is sent, and the notices above the box
 * (nothing given yet, changes waiting for the person, a tool that cannot be de-identified).
 */
export function useChatCopyComposer(input: {
  readonly environmentId: EnvironmentId;
  /** The chat, by the id it has or will be sent with. */
  readonly threadRef: ScopedThreadRef;
  /** False for a chat that has not been sent yet. */
  readonly sent: boolean;
  /** The chat's folder as a project: what files are chosen from before the first message. */
  readonly projectId: ProjectId | null;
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
  /** The AI tool the chat uses now, by the name the person picked it under. */
  readonly toolName: string;
  /** No message of this chat has been sent yet. */
  readonly firstMessage: boolean;
  readonly prompt: string;
  readonly attachments: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** False where this connection may only read the chat. */
  readonly canOperate: boolean;
  readonly checkingRun?: string | null;
  readonly stopCheck?: (() => void) | undefined;
  /** Sends the message as it stands, past the check. */
  readonly onSendAnyway: () => void;
  readonly onSendUnmasked: () => void;
  /**
   * Switches this Unmasked chat to Masked or Redacted. Undefined when it cannot be switched here.
   */
  readonly onLeaveUnmasked: ((next: "masked" | "redacted") => void) | undefined;
  /** The server refused this chat's latest turn because it is Unmasked beside sealed files. */
  readonly sealedRefusal: boolean;
  /** Opens the list of AI tools. Null where the tool cannot be changed. */
  readonly onChooseTool: (() => void) | null;
  /** What reads and changes a file's review. The computer's own, unless a test gives another. */
  readonly deidentifyClient?: DeidentifyClient;
}): {
  /** The chat is Masked or Redacted and de-identification is on: its AI works on a copy. */
  readonly deidentified: boolean;
  readonly bannerItems: ReadonlyArray<ComposerBannerStackItem>;
  /** Call before sending. False: the message is not sent, and a notice says why. */
  readonly guardSend: () => boolean;
  /** What sending the message now would give the AI from the folder for the first time. */
  readonly newlyGiven: ReadonlyArray<NewlyGiven>;
  /** Call once a message has gone: what it gave is not new to the chat any more. */
  readonly noteSent: () => void;
  readonly openFiles: () => void;
  /** The control beside the privacy control. Null where the chat has no list of files. */
  readonly filesControl: ReactNode;
  readonly dialog: ReactNode;
} {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, threadRef, chatKey, cwd, mode, confinement } = input;
  const copyStatus = useChatCopyStatus(threadRef);
  const actions = useChatCopyActions(threadRef, input.projectId);
  const settledSeen = useSettledSeenFor(threadRef);
  const addedSinceSend = useAddedSinceSendFor(threadRef);
  const asked = useEmptyHandedAskedFor(chatKey);
  const [filesOpen, setFilesOpen] = useState(false);
  // A file of the list opened in the studio. The list waits behind it and comes back after.
  const [reviewFile, setReviewFile] = useState<DeidentifyFileRef | null>(null);
  const [busy, setBusy] = useState(false);
  const [filesProblem, setFilesProblem] = useState<string | null>(null);
  const [heldProblem, setHeldProblem] = useState<string | null>(null);

  const deidentified = mode !== "unmasked" && input.status?.mode !== "off";
  // Files are opened for review on this computer only, with the detection set up on it.
  const canReview =
    deidentified && (input.status?.mode === "cloud" || input.status?.mode === "selfHosted");
  const files = copyStatus === null ? null : chatFilesOf(copyStatus);
  const held = copyStatus === null ? [] : heldChangesOf(copyStatus);
  // The server keeps the list, before the first message too: a chat with no folder has none.
  const canChange = input.canOperate && actions.allowed && (input.sent || input.projectId !== null);

  // The folder's own entries, before the first message: whether it has files to give at all.
  const top = useEnvironmentQuery(
    deidentified && input.firstMessage && cwd !== null
      ? projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath: "" } })
      : null,
    resolve,
  );
  // Hidden entries, such as version history, are never given to the AI.
  const folderHasFiles = (top.data?.entries ?? []).some(
    (entry) => !entry.path.split("/").some((segment) => segment.startsWith(".")),
  );

  const mentions = collectComposerInlineTokens(`${input.prompt} `).flatMap((token) =>
    token.type === "mention" ? [token.value] : [],
  );
  const folders = new Set(
    (top.data?.entries ?? []).flatMap((entry) => (entry.kind === "directory" ? [entry.path] : [])),
  );
  const pending: ReadonlyArray<PendingChatFile> = [
    ...mentions.map((path) => ({
      key: `mention:${path}`,
      name: fileBasename(path),
      path,
      folder: folders.has(path),
    })),
    ...input.attachments.map((attachment) => ({
      key: `attachment:${attachment.id}`,
      name: attachment.name,
      path: null,
      folder: false,
    })),
  ];
  const emptyHanded = (acknowledged: boolean) =>
    firstMessageIsEmptyHanded({
      mode: deidentified ? mode : "unmasked",
      firstMessage: input.firstMessage,
      folderHasFiles,
      prompt: input.prompt,
      attachments: input.attachments.length,
      chatHasFiles: files !== null && !files.empty,
      acknowledged,
    });
  const heldByConfinement = sendHeldByConfinement({ status: input.status, confinement, mode });
  // Unmasked beside sealed files: this computer knows it, or another computer's server said so.
  const heldBySealing =
    sendHeldBySealing({
      mode,
      sealedFolder: input.control.kind === "choose" && input.control.sealed,
    }) ||
    (mode === "unmasked" && input.sealedRefusal);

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
    // The person acted on the notice: should the files go again, it is said again.
    setEmptyHandedAsked(chatKey, false);
    void change(() => actions.add(paths));
  };
  // The whole folder is one item the server keeps current, however many files it holds.
  const addWholeFolder = () => add(["."]);
  const settle = async (changes: ReadonlyArray<HeldChange>, action: HeldAction) => {
    setHeldProblem(null);
    const outcome = await actions.settle(changes, action);
    if (!outcome.ok) {
      setHeldProblem(copyRefusalSentence(outcome.failure, resolve));
      return;
    }
    // Asked for and not done: the row now says why it waits, and this says it was not done.
    if (outcome.stillWaiting.length > 0) {
      setHeldProblem(notMadeSentence(outcome.stillWaiting.length, resolve));
    }
  };

  const guardSend = () => {
    if (heldByConfinement || heldBySealing) return false;
    if (emptyHanded(asked)) {
      setEmptyHandedAsked(chatKey, true);
      return false;
    }
    return true;
  };

  const bannerItems: Array<ComposerBannerStackItem> = [];
  const [continued, setContinued] = useState<string | null>(null);
  const check = copyStatus?.check;
  if (check && check.runId === input.checkingRun) {
    const offer = check.phase === "choice" && continued !== check.runId;
    bannerItems.push({
      id: "privacy-check",
      variant: "info",
      wrap: true,
      icon: <FileClockIcon />,
      title: <span role="status">{checkSentence(check, resolve)}</span>,
      actions:
        offer && input.canOperate && input.stopCheck ? (
          <>
            <Button size="xs" variant="ghost" onClick={() => setContinued(check.runId)}>
              {resolve(KEEP_WAITING)}
            </Button>
            <Button size="xs" variant="ghost" onClick={input.stopCheck}>
              {resolve(TRY_LATER)}
            </Button>
          </>
        ) : undefined,
    });
  }
  const leave = input.canOperate ? input.onLeaveUnmasked : undefined;
  if (heldBySealing) {
    bannerItems.push({
      id: "privacy-unmasked-sealed",
      variant: "warning",
      // Says the message was not sent: read whole, never cut.
      wrap: true,
      icon: <ShieldAlertIcon />,
      title: resolve(UNMASKED_SEALED_TEXT),
      actions:
        leave === undefined ? undefined : (
          <>
            <Button size="xs" variant="ghost" onClick={() => leave("masked")}>
              {gt`Switch to Masked`}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => leave("redacted")}>
              {gt`Switch to Redacted`}
            </Button>
          </>
        ),
    });
  } else if (heldByConfinement && confinement.kind === "notConfinable") {
    // A folder with sealed files takes no Unmasked chat: only another AI tool is offered there.
    const sealedFolder = input.control.kind === "choose" && input.control.sealed;
    const canUnmask =
      input.canOperate &&
      !sealedFolder &&
      (input.control.kind === "choose" || (input.control.kind === "readOnly" && input.sent));
    bannerItems.push({
      id: "privacy-cannot-confine",
      variant: "warning",
      // Says the message was not sent: read whole, never cut.
      wrap: true,
      icon: <ShieldAlertIcon />,
      title: notConfinableSentence(confinement, input.toolName, resolve),
      description: sealedFolder
        ? gt`Your message is not sent. Choose another AI tool: Unmasked is unavailable while this folder has sealed files.`
        : gt`Your message is not sent. Choose another AI tool, or send it Unmasked.`,
      actions:
        input.onChooseTool === null && !canUnmask ? undefined : (
          <>
            {input.onChooseTool === null ? null : (
              <Button size="xs" variant="ghost" onClick={input.onChooseTool}>
                {gt`Choose another AI tool`}
              </Button>
            )}
            {canUnmask ? (
              <Button size="xs" variant="ghost" onClick={input.onSendUnmasked}>
                {gt`Send this chat Unmasked`}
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
      title: gt`Your AI has no files in this chat, so it cannot read this folder's documents.`,
      actions: (
        <>
          <Button size="xs" variant="ghost" onClick={openFiles} data-no-files-action="add">
            {gt`Add files`}
          </Button>
          <Button size="xs" variant="ghost" onClick={addWholeFolder} data-no-files-action="folder">
            {gt`Add the whole folder`}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={input.onSendAnyway}
            data-no-files-action="send"
          >
            {gt`Send anyway`}
          </Button>
        </>
      ),
    });
  }
  if (held.length > 0) {
    const all = appliableChanges(held);
    bannerItems.push({
      id: "privacy-held-changes",
      variant: "info",
      icon: <FileClockIcon />,
      title: gt`${plural({ count: held.length }, { one: part`${{ count: held.length }} change is waiting for you`, other: part`${{ count: held.length }} changes are waiting for you` })}`,
      description: gt`Nothing in your folder changes until you decide.`,
      actions:
        canChange && all.length > 1 ? (
          <Button
            size="xs"
            variant="outline"
            data-held-apply-all
            onClick={() => void settle(all, "apply")}
          >
            {gt`Apply all`}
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
  // The server's record, so a change settled on another device is said here too.
  const record = copyStatus === null ? [] : settledChangesOf(copyStatus);
  const sentenceOf = (entry: (typeof record)[number]) =>
    settledSentence(
      {
        outcome: entry.outcome,
        savedName: entry.savedAs === null ? null : fileNameInText(fileBasename(entry.savedAs)),
      },
      entry.path === null ? null : fileNameInText(fileBasename(entry.path)),
      resolve,
    );
  const settled = settledSince(record, settledSeen);
  const [newest] = settled;
  if (newest !== undefined) {
    const sentences = settled.map((entry) => ({ id: entry.id, text: sentenceOf(entry) }));
    const [only] = sentences;
    bannerItems.push({
      id: "privacy-held-settled",
      variant: "success",
      icon: <CheckIcon />,
      title:
        sentences.length === 1 && only !== undefined
          ? only.text
          : gt`${plural({ count: sentences.length }, { one: part`${{ count: sentences.length }} change settled`, other: part`${{ count: sentences.length }} changes settled` })}`,
      children:
        sentences.length > 1 ? (
          <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto text-start text-muted-foreground text-sm">
            {sentences.map((sentence) => (
              <li key={sentence.id}>{sentence.text}</li>
            ))}
          </ul>
        ) : undefined,
      dismissLabel: gt`Dismiss`,
      onDismiss: () => markSettledSeen(threadRef, newest.at),
    });
  }
  const settledRecord: ReadonlyArray<SettledRecordRow> = record.map((entry) => ({
    id: entry.id,
    text: sentenceOf(entry),
    at: entry.at,
  }));

  const given = (files === null ? 0 : filesGivenCount(files)) + pending.length;
  // The whole folder reads as the whole folder: before the first message its files are not
  // counted yet, and after it the count is the folder's own.
  const whole = files?.rows.find((row) => row.kind === "wholeFolder");
  const wholeCounted = whole !== undefined && whole.state !== "chosen";
  // Every other row lies inside the folder, so the folder's own count is the count.
  const wholeCount = (whole?.files ?? 0) + (files?.attached ?? 0);
  const filesControl = deidentified ? (
    <ComposerControl
      aria-label={
        whole === undefined
          ? gt`${plural({ count: given }, { "=0": "What your AI can see in this chat: no files", one: part`What your AI can see in this chat: ${{ count: given }} file`, other: part`What your AI can see in this chat: ${{ count: given }} files` })}`
          : wholeCounted
            ? gt`${plural({ count: wholeCount }, { one: part`What your AI can see in this chat: the whole folder, ${{ count: wholeCount }} file`, other: part`What your AI can see in this chat: the whole folder, ${{ count: wholeCount }} files` })}`
            : gt`What your AI can see in this chat: the whole folder`
      }
      title={gt`Files your AI can see in this chat`}
      data-chat-files-control={whole === undefined ? given : wholeCounted ? wholeCount : "folder"}
      onClick={openFiles}
    >
      <ComposerControlIcon icon={whole === undefined ? FilesIcon : FolderOpenIcon} />
      {whole !== undefined && !wholeCounted ? (
        <span data-composer-control-label>{gt({ context: "all files" })`All`}</span>
      ) : (whole === undefined ? given : wholeCount) > 0 ? (
        <span data-composer-control-label className="tabular-nums">
          {gt`${plural({ count: whole === undefined ? given : wholeCount }, { one: part`${{ count: whole === undefined ? given : wholeCount }} file`, other: part`${{ count: whole === undefined ? given : wholeCount }} files` })}`}
        </span>
      ) : null}
    </ComposerControl>
  ) : null;

  const dialog = (
    <>
      <ChatFilesDialog
        open={filesOpen && reviewFile === null}
        onOpenChange={setFilesOpen}
        environmentId={environmentId}
        cwd={cwd}
        folderName={cwd === null ? "" : fileBasename(cwd)}
        mode={deidentified ? mode : "unmasked"}
        files={files}
        pending={pending}
        settled={settledRecord}
        canChange={canChange}
        busy={busy}
        problem={filesProblem}
        onAdd={add}
        onAddWholeFolder={addWholeFolder}
        onRemove={(path) => void change(() => actions.remove([path === "" ? "." : path]))}
        projectId={input.projectId}
        onReview={canReview ? setReviewFile : undefined}
      />
      <DeidentifyStudioDialog
        {...(input.deidentifyClient === undefined ? {} : { client: input.deidentifyClient })}
        chatMode={mode === "redacted" ? "redact" : "mask"}
        file={reviewFile}
        // Before the first message nothing has been sent, so there is no earlier copy to speak of.
        inChatCopy={input.sent}
        onOpenChange={(open) => {
          if (!open) setReviewFile(null);
        }}
        open={reviewFile !== null}
      />
    </>
  );

  const newlyGiven = deidentified
    ? newlyGivenOf({ status: copyStatus, prompt: input.prompt, addedSinceSend })
    : [];
  const noteSent = () => clearAddedSinceSend(threadRef);

  return {
    deidentified,
    bannerItems,
    guardSend,
    newlyGiven,
    noteSent,
    openFiles,
    filesControl,
    dialog,
  };
}
