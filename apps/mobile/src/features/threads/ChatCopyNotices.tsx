import {
  chatFilesOf,
  checkSentence,
  KEEP_WAITING,
  TRY_LATER,
  confinementInChat,
  filesGivenCount,
  notConfinableSentence,
  toolConfinementOf,
  UNMASKED_CONSENT,
} from "@t3tools/client-runtime/state/chat-copy";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  refusedForSealedFiles,
  sendHeldByConfinement,
  UNMASKED_SEALED_TEXT,
} from "@t3tools/client-runtime/state/thread-privacy";
import type { ChatPrivacyMode, ScopedThreadRef, ServerProvider } from "@t3tools/contracts";
import { useGT, useMessages, plural, part } from "gt-react-native";
import { useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  useChatCopyStatus,
  useThreadConfinementRefusal,
  useThreadSealedRefusal,
} from "../../state/chat-copy";
import { useThreadShell } from "../../state/entities";
import { usePrivacyStatus } from "../../state/privacy";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { sealingHoldOf } from "../privacy/privacy.logic";
import { LOCK_SYMBOL } from "../privacy/privacySymbols";

/** How often the computer is asked again while a turn waits for a file to be sealed. */
const SEALING_HOLD_POLL_MS = 1_500;

/**
 * What the phone says above the message box about a chat's de-identified copy, which lives on
 * the computer the chat runs on: a tool that computer cannot de-identify, the changes that wait
 * for the person, and how many files the AI has. The details open in the privacy sheet.
 */
export function ChatCopyNotices(props: {
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  readonly mode: ChatPrivacyMode | undefined;
  /** The AI tool the chat uses, as its computer reports it. */
  readonly provider: ServerProvider | undefined;
  readonly canOperateThread: boolean;
  readonly stopCheck?: (() => void) | undefined;
  readonly onOpenPrivacy: () => void;
  readonly onChooseTool: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = useChatCopyStatus(props.threadRef);
  const [continued, setContinued] = useState<string | null>(null);
  const refusal = useThreadConfinementRefusal(props.threadRef);
  // Its computer refused it as Unmasked beside sealed files: only Masked or Redacted is sent there.
  const refusedTurn = useThreadSealedRefusal(props.threadRef);
  const sealedRefusal = refusedTurn && props.mode === "unmasked";
  // The phone keeps no sealed state: it learns Unmasked is refused here from that refusal.
  const [refusedUnmasked, setRefusedUnmasked] = useState<string | null>(null);
  const setPrivacyMode = useAtomCommand(threadEnvironment.setPrivacyMode);
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const privacy = usePrivacyStatus(threadRef?.environmentId ?? null);
  const turnStarting =
    shell?.runtime?.status === "preparing" ||
    shell?.runtime?.status === "queued" ||
    shell?.runtime?.status === "starting";
  // A turn that waits for a file still arriving in a sealed folder says so only in the status.
  const awaitsSealedFolder = turnStarting && (privacy.status?.sealedFolders ?? 0) > 0;
  const refreshPrivacy = privacy.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the computer holds a turn while a file is sealed and pushes nothing, so its status is read again while the turn has not started
  useEffect(() => {
    if (!awaitsSealedFolder) return;
    const timer = setInterval(refreshPrivacy, SEALING_HOLD_POLL_MS);
    return () => clearInterval(timer);
  }, [awaitsSealedFolder, refreshPrivacy]);
  const sealingHold = turnStarting ? sealingHoldOf(privacy.status, shell?.projectId ?? null) : null;
  const check = status?.check;
  const checking = check && check.runId === shell?.runtime?.activeRunId ? check : null;
  if (threadRef === null) return null;

  const confinement = confinementInChat(
    toolConfinementOf(props.provider),
    refusal,
    props.provider?.instanceId,
  );
  // That computer's settings are not known here: it decides, and its refusal is what shows.
  const cannotConfine =
    confinement.kind === "notConfinable" &&
    sendHeldByConfinement({ status: null, confinement, mode: props.mode });
  const files = status === null ? null : chatFilesOf(status);
  const waiting = status?.held.length ?? 0;
  const given = files === null ? 0 : filesGivenCount(files);

  const offersUnmasked = !refusedTurn && refusedUnmasked !== threadRef.threadId;
  const unmask = async () => {
    const result = await setPrivacyMode({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "unmasked" },
    });
    if (result._tag !== "Failure" || !refusedForSealedFiles(squashAtomCommandFailure(result))) {
      return;
    }
    setRefusedUnmasked(threadRef.threadId);
    Alert.alert(gt`Unmasked mode is unavailable in this folder`, m(UNMASKED_SEALED_TEXT), [
      { text: gt`OK`, style: "cancel" },
      { text: gt`Choose another AI tool`, onPress: props.onChooseTool },
    ]);
  };
  const sendUnmasked = () =>
    Alert.alert(gt`Send this chat unmasked?`, m(UNMASKED_CONSENT), [
      { text: gt`Keep it masked`, style: "cancel" },
      { text: gt`Switch to Unmasked`, style: "destructive", onPress: () => void unmask() },
    ]);

  const leaveUnmasked = (privacyMode: "masked" | "redacted") =>
    void setPrivacyMode({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, privacyMode },
    });

  if (
    !sealedRefusal &&
    !cannotConfine &&
    checking === null &&
    sealingHold === null &&
    waiting === 0 &&
    (files === null || !files.active)
  ) {
    return null;
  }
  return (
    <View className="gap-2 px-4 pb-3">
      {checking === null ? null : (
        <View className="gap-2 rounded-2xl border border-border bg-card-alt p-3.5">
          <AppText textRole="footnote" accessibilityLiveRegion="polite" className="text-foreground">
            {checkSentence(checking, m)}
          </AppText>
          {props.canOperateThread &&
          props.stopCheck &&
          checking.phase === "choice" &&
          continued !== checking.runId ? (
            <View className="flex-row flex-wrap gap-2">
              <Button label={m(KEEP_WAITING)} onPress={() => setContinued(checking.runId)} />
              <Button tone="text" label={m(TRY_LATER)} onPress={props.stopCheck} />
            </View>
          ) : null}
        </View>
      )}
      {sealingHold === null ? null : (
        <View className="flex-row items-center gap-2.5 rounded-2xl border border-border bg-card-alt p-3.5">
          <SymbolView name={LOCK_SYMBOL} size={14} tintColorClassName="accent-icon-muted" />
          <AppText textRole="footnote" className="min-w-0 flex-1 text-foreground">
            {gt`${plural({ count: sealingHold.files }, { one: part`Sealing ${{ count: sealingHold.files }} new file in ${{ folder: sealingHold.folder }}…`, other: part`Sealing ${{ count: sealingHold.files }} new files in ${{ folder: sealingHold.folder }}…` })}`}
          </AppText>
        </View>
      )}
      {sealedRefusal ? (
        <View className="gap-2.5 rounded-2xl border border-border bg-card-alt p-3.5">
          <AppText textRole="footnote" className="text-foreground">
            {m(UNMASKED_SEALED_TEXT)}
          </AppText>
          {props.canOperateThread ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                label={gt`Switch to Masked`}
                onPress={() => leaveUnmasked("masked")}
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Switch to Redacted`}
                onPress={() => leaveUnmasked("redacted")}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {cannotConfine ? (
        <View className="gap-2.5 rounded-2xl border border-border bg-card-alt p-3.5">
          <AppText textRole="footnote" className="text-foreground">
            {notConfinableSentence(
              confinement,
              props.provider?.displayName ?? props.provider?.driver ?? gt`This AI tool`,
              m,
            )}
          </AppText>
          <AppText textRole="footnote" className="text-foreground-muted">
            {offersUnmasked
              ? gt`Your message is not sent. Choose another AI tool, or send it Unmasked.`
              : gt`Your message is not sent. Choose another AI tool.`}
          </AppText>
          {props.canOperateThread ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                label={gt`Choose another AI tool`}
                onPress={props.onChooseTool}
              />
              {offersUnmasked ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Send this chat Unmasked`}
                  onPress={sendUnmasked}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {waiting > 0 ? (
        <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card-alt p-3.5">
          <View className="min-w-0 flex-1 gap-0.5">
            <AppText textRole="footnote" className="font-t3-medium text-foreground">
              {gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} change is waiting for you`, other: part`${{ count: waiting }} changes are waiting for you` })}`}
            </AppText>
            <AppText textRole="footnote" className="text-foreground-muted">
              {gt`Nothing in your folder changes until you decide.`}
            </AppText>
          </View>
          <Button
            size="compact"
            label={gt({ context: "verb, opens the changes that wait for the person" })`Review`}
            onPress={props.onOpenPrivacy}
          />
        </View>
      ) : null}
      {files !== null && files.active ? (
        <Pressable
          accessibilityRole="button"
          onPress={props.onOpenPrivacy}
          className="flex-row items-center gap-2 active:opacity-70"
        >
          <SymbolView name="doc.text" size={13} tintColorClassName="accent-icon-muted" />
          <AppText textRole="footnote" className="min-w-0 flex-1 text-foreground-muted">
            {gt`${plural({ count: given }, { "=0": "Your AI has no files in this chat yet", one: part`Your AI can see ${{ count: given }} file in this chat`, other: part`Your AI can see ${{ count: given }} files in this chat` })}`}
          </AppText>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-subtle" />
        </Pressable>
      ) : null}
    </View>
  );
}
