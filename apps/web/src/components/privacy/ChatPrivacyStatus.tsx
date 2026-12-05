import {
  notConfinableSentence,
  type ToolConfinement,
} from "@t3tools/client-runtime/state/chat-copy";
import {
  type ChatModeControl,
  chatMaskingState,
  type ChatMaskingState,
  UNMASKED_SEALED_TEXT,
} from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  EraserIcon,
  FilesIcon,
  SettingsIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "lucide-react";
import { useEffect } from "react";

import { providerWords, resolveProviderWords } from "~/doedesk/providerConnections";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { useChatCopyStatus } from "~/privacy/chatCopy";
import { useChatPrivacyMode } from "~/privacy/chatPrivacyMode";
import { clearOpenChatMode, setOpenChatMode } from "~/privacy/openChatMode";
import { usePrivacyStatus, useSealedDocuments } from "~/privacy/privacyClient";
import { useThreadRunPrivacy } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";
import { providerClients } from "../settings/providerDriverMeta";
import { CHAT_MODE_DESCRIPTIONS, CHAT_MODE_LABELS, CHAT_MODES } from "./chatModeLabels";
import { sealedReaderSentences } from "./sealReader";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

const ICONS = {
  masked: ShieldCheckIcon,
  notMasked: ShieldOffIcon,
  notSending: ShieldAlertIcon,
} as const;

const MODE_ICONS = {
  masked: ShieldCheckIcon,
  redacted: EraserIcon,
  unmasked: ShieldOffIcon,
} as const;

/** The tint of whatever says a chat is sent as written, so it is seen before Send. */
const EXPOSED_CLASS =
  "border-warning/25 bg-warning/10 text-warning-foreground hover:bg-warning/16 hover:text-warning-foreground dark:text-warning-foreground";

type Translate = ReturnType<typeof useGT>;
type Resolve = ReturnType<typeof useMessages>;
type Words = ReturnType<typeof resolveProviderWords>;

/** The pill's one word: the chat's mode, or why it has none. What it means is in the popover. */
const labelOf = (state: ChatMaskingState, gt: Translate, resolve: Resolve): string => {
  switch (state.kind) {
    case "masked":
      return resolve(CHAT_MODE_LABELS[state.redacted ? "redacted" : "masked"]);
    case "notMasked":
      return resolve(CHAT_MODE_LABELS.unmasked);
    case "notSending":
      return gt("Held", { $context: "status of a chat: its requests are held back, not sent" });
  }
};

/** What is known about this chat's protection, one sentence each. */
const sentencesOf = (
  state: ChatMaskingState,
  words: Words,
  confinement: ToolConfinement,
  gt: Translate,
  resolve: Resolve,
  sent: boolean,
  sealedFolder: boolean,
): Array<string> => {
  const { tool, company } = words;
  switch (state.kind) {
    case "masked":
      return [
        state.redacted
          ? gt(
              "Personal details are removed before this chat reaches {company}. Nothing is put back in the reply.",
              { company },
            )
          : gt("Personal details are replaced before this chat reaches {company}.", { company }),
        gt("Your AI works only on the files you give this chat, de-identified."),
        ...(state.sealed > 0
          ? [
              gt(
                "{count, plural, one {{count} sealed file here. Work on it is slower and runs no commands.} other {{count} sealed files here. Work on them is slower and runs no commands.}}",
                { count: state.sealed },
              ),
            ]
          : [
              // Said only without sealed files, so de-identification is not taken for sealing.
              gt("Amounts, dates and wording still reach {company}. Seal a file to keep it away.", {
                company,
              }),
            ]),
      ];
    case "notMasked":
      if (state.reason === "chat") {
        return [
          gt("You chose to send this chat to {company} as written.", { company }),
          ...(sent
            ? [gt("Each message sends this chat's earlier messages again, as written.")]
            : []),
          gt("In this chat your AI can reach your whole computer, DoeDesk's data folder included."),
        ];
      }
      return [
        gt("De-identification is off. This chat reaches {company} as written.", { company }),
        gt("That is set in Privacy settings, not in this chat."),
      ];
    case "notSending":
      switch (state.reason) {
        case "notSetUp":
          return [
            gt("Nothing is sent to {company} until de-identification is set up.", { company }),
          ];
        case "terms":
          return [gt("Nothing is sent until you accept the current Terms of Use.")];
        case "stopped":
          return [
            gt("Nothing is sent to {company} while de-identification is not running.", {
              company,
            }),
          ];
        case "cannotConfine":
          return [
            notConfinableSentence(
              confinement.kind === "notConfinable"
                ? confinement
                : { kind: "notConfinable", reason: "refused" },
              tool,
              resolve,
            ),
            sealedFolder
              ? gt(
                  "Your message is not sent. Choose another AI tool: Unmasked is unavailable while this folder has sealed files.",
                )
              : gt("Your message is not sent. Choose another AI tool, or send it Unmasked."),
          ];
        case "sealed":
          return [resolve(UNMASKED_SEALED_TEXT)];
      }
  }
};

type OfferedControl = Extract<ChatModeControl, { kind: "choose" | "fixed" }>;

/** True for a mode the chosen AI tool cannot carry out on this computer. */
const notSentWith = (control: OfferedControl, mode: ChatPrivacyMode): boolean =>
  control.kind === "choose" && !control.deidentifies && mode !== "unmasked";

/** True for Unmasked in a folder that has sealed files: choosing it is refused with the reason. */
const refusedBySealing = (control: OfferedControl, mode: ChatPrivacyMode): boolean =>
  control.kind === "choose" && control.sealed && mode === "unmasked";

/** What a mode does, or why it cannot be chosen or is not sent. */
function useModeDescription(
  control: OfferedControl,
  locked: boolean,
): (mode: ChatPrivacyMode) => string {
  const gt = useGT();
  const resolve = useMessages();
  return (mode) =>
    locked && mode !== control.mode
      ? gt("Apply or discard the changes that are waiting for you first.")
      : refusedBySealing(control, mode)
        ? resolve(UNMASKED_SEALED_TEXT)
        : notSentWith(control, mode)
          ? gt(
              "Not sent with the AI tool you chose: it cannot be used in a Masked or Redacted chat.",
            )
          : resolve(CHAT_MODE_DESCRIPTIONS[mode]);
}

/** The three modes side by side, where the composer has room for them. */
function ChatModeSegments({
  control,
  locked,
  onChoose,
}: {
  readonly control: Extract<ChatModeControl, { kind: "choose" | "fixed" }>;
  /** Changes of the AI wait for the person: the mode stays until they are settled. */
  readonly locked: boolean;
  readonly onChoose: (mode: ChatPrivacyMode) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const describe = useModeDescription(control, locked);
  return (
    <div
      role="group"
      aria-label={gt("How this chat is sent")}
      data-chat-privacy-modes={control.mode}
      className="ms-1 flex shrink-0 items-center gap-0.5 rounded-(--control-radius) bg-input/40 p-0.5"
    >
      {CHAT_MODES.map((mode) => {
        const pressed = control.mode === mode;
        return (
          <ComposerControl
            key={mode}
            size="xs"
            aria-pressed={pressed}
            disabled={(control.kind === "fixed" || locked) && !pressed}
            title={describe(mode)}
            aria-disabled={refusedBySealing(control, mode) && !pressed ? true : undefined}
            data-not-sent={notSentWith(control, mode) ? "true" : undefined}
            onClick={() => onChoose(mode)}
            className={cn(
              pressed && mode === "unmasked" && EXPOSED_CLASS,
              notSentWith(control, mode) && "text-muted-foreground line-through",
              refusedBySealing(control, mode) && !pressed && "text-muted-foreground opacity-64",
            )}
          >
            <span data-composer-control-label>{resolve(CHAT_MODE_LABELS[mode])}</span>
          </ComposerControl>
        );
      })}
    </div>
  );
}

/** The three modes as a list, each with what it does: the menu of the chip. */
function ChatModeOptions({
  control,
  locked,
  onChoose,
}: {
  readonly control: Extract<ChatModeControl, { kind: "choose" | "fixed" }>;
  readonly locked: boolean;
  readonly onChoose: (mode: ChatPrivacyMode) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const describe = useModeDescription(control, locked);
  return (
    <div role="radiogroup" aria-label={gt("How this chat is sent")} className="-mx-1 flex flex-col">
      {CHAT_MODES.map((mode) => {
        const checked = control.mode === mode;
        const Icon = MODE_ICONS[mode];
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={checked}
            data-not-sent={notSentWith(control, mode) ? "true" : undefined}
            disabled={(control.kind === "fixed" || locked) && !checked}
            aria-disabled={refusedBySealing(control, mode) && !checked ? true : undefined}
            onClick={() => onChoose(mode)}
            className="flex cursor-pointer items-start gap-2 rounded-md px-1 py-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 aria-disabled:opacity-64"
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "mt-0.5 size-4 shrink-0",
                checked && mode === "unmasked" ? "text-warning" : "text-muted-foreground",
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium text-sm">{resolve(CHAT_MODE_LABELS[mode])}</span>
              <span className="text-muted-foreground text-xs">{describe(mode)}</span>
            </span>
            {checked ? <CheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The state of this chat's protection, beside the composer: de-identified, sent as written,
 * or held. One word on the pill, the reasons in its popover. It reads what the app
 * already holds and asks the server nothing.
 */
export function ChatPrivacyStatus({
  environmentId,
  threadRef,
  projectId,
  driver,
  confinement,
  toolName,
  compact,
  onOpenFiles,
}: {
  readonly environmentId: EnvironmentId;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  readonly projectId: ProjectId | null;
  /** The driver kind of the provider this chat uses now. */
  readonly driver: ProviderDriverKind;
  /** Whether the computer the chat runs on can de-identify that provider's tool. */
  readonly confinement: ToolConfinement;
  /** That tool, by the name the person picked it under. */
  readonly toolName: string;
  /** Icon only, where the composer is narrow. */
  readonly compact: boolean;
  /** Opens the list of files the AI has in this chat. */
  readonly onOpenFiles: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  // The privacy status is this computer's; a chat on another one speaks through its own turns.
  const local = usePrimaryEnvironmentId() === environmentId;
  const privacy = usePrivacyStatus();
  const turns = useThreadRunPrivacy(threadRef);
  const status = local && privacy.kind === "ready" ? privacy.status : null;
  const sealed = useSealedDocuments(
    status !== null && (status.sealedDocuments ?? 0) > 0 ? projectId : null,
  );
  const { mode, control, choose, sealedFolder, leaveUnmasked } = useChatPrivacyMode({
    environmentId,
    threadRef,
    projectId,
    driver,
    confinement,
  });
  const chooseMode = useStableCallback(choose);
  const canLeave = leaveUnmasked !== undefined;
  const leave = useStableCallback(
    (next: "masked" | "redacted"): Promise<boolean> =>
      leaveUnmasked?.(next) ?? Promise.resolve(false),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the command palette and the seal dialog, outside this tree, which chat's mode their actions change
  useEffect(() => {
    setOpenChatMode({
      control,
      choose: chooseMode,
      ...(canLeave ? { leaveUnmasked: leave } : {}),
    });
    return () => clearOpenChatMode(chooseMode);
  }, [control, chooseMode, canLeave, leave]);
  // The server refuses a change of mode while changes of the AI wait: the control says so first.
  const locked = (useChatCopyStatus(threadRef)?.held.length ?? 0) > 0;
  if (local && status === null) return null;
  const state = chatMaskingState({
    status,
    confinement,
    turns,
    sealed: sealed?.documents.length ?? 0,
    mode,
    sealedFolder,
  });
  if (state === null) return null;
  const offered = control.kind === "choose" || control.kind === "fixed" ? control : null;

  const words = resolveProviderWords(
    providerWords(driver, providerClients.get(driver)?.label ?? driver),
    resolve,
  );
  const sentenceWords = { ...words, tool: toolName };
  const label = labelOf(state, gt, resolve);
  // Sent as written: tinted, so it is seen before Send. Held back: nothing leaves, so only the icon.
  const exposed = state.kind === "notMasked";
  // The segments already name the mode: beside them the chip keeps its words only for a warning.
  const segments = offered !== null && !compact;
  // The Unmasked option already carries this sentence as its description: not said twice.
  const saidByOption =
    offered !== null &&
    refusedBySealing(offered, "unmasked") &&
    !(locked && offered.mode !== "unmasked")
      ? resolve(UNMASKED_SEALED_TEXT)
      : null;
  return (
    <>
      <Popover>
        <PopoverTrigger
          render={
            <ComposerControl
              aria-label={gt("Privacy of this chat: {label}", { label })}
              data-chat-privacy-status={state.kind}
              className={cn(exposed && EXPOSED_CLASS)}
            />
          }
        >
          <ComposerControlIcon
            icon={ICONS[state.kind]}
            className={
              exposed ? "text-current" : state.kind === "notSending" ? "text-warning" : undefined
            }
          />
          {/* Narrow, the chip is the whole control: it says the mode unless that is plain Masked. */}
          {(segments && state.kind !== "notSending") ||
          (compact && state.kind === "masked" && !state.redacted) ? null : (
            <span data-composer-control-label>{label}</span>
          )}
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" width="md">
          <div className="flex flex-col gap-2 text-start">
            <PopoverTitle>{label}</PopoverTitle>
            {offered === null ? null : (
              <ChatModeOptions control={offered} locked={locked} onChoose={choose} />
            )}
            {[
              ...sentencesOf(
                state,
                sentenceWords,
                confinement,
                gt,
                resolve,
                threadRef !== null,
                sealedFolder,
              ),
              // Who reads this folder's sealed files, said only where there are some.
              ...(status !== null && state.kind === "masked" && state.sealed > 0
                ? sealedReaderSentences(status, resolve)
                : []),
            ]
              .filter((sentence) => sentence !== saidByOption)
              .map((sentence) => (
                <p key={sentence} className="text-muted-foreground text-sm">
                  {sentence}
                </p>
              ))}
            <div className="-mx-1 mt-1 flex flex-col gap-1 border-t pt-2">
              {state.kind === "masked" ? (
                <PopoverClose
                  render={<Button variant="ghost" size="sm" className="justify-start" />}
                  onClick={onOpenFiles}
                >
                  <FilesIcon />
                  {gt("Files your AI can see")}
                  <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground rtl:rotate-180" />
                </PopoverClose>
              ) : null}
              {local ? (
                <PopoverClose
                  render={<Button variant="ghost" size="sm" className="justify-start" />}
                  onClick={() => void navigate({ to: "/settings/privacy" })}
                >
                  <SettingsIcon />
                  {gt("Privacy settings")}
                  <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground rtl:rotate-180" />
                </PopoverClose>
              ) : (
                <p className="px-1 text-muted-foreground text-xs">
                  {gt("Runs on another computer. Change its privacy settings there.")}
                </p>
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {segments ? <ChatModeSegments control={offered} locked={locked} onChoose={choose} /> : null}
    </>
  );
}
