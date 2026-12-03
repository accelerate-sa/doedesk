import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ProjectId, ScopedThreadRef, ServerProvider } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { Keyboard, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { termsAcceptanceBlocks } from "../privacy/privacy.logic";
import { CLOUD_MESSAGES } from "../privacy/privacyMessages";
import { CHAT_MODE_SYMBOLS } from "../privacy/privacySymbols";
import { useTermsBlockedSheet } from "../privacy/TermsAcceptanceSheet";
import { useChatMode } from "../privacy/useChatMode";

/**
 * Says above the message box how a chat is sent, and opens the control that changes it: the
 * chat's privacy sheet, or for a chat not sent yet the choice of the mode it starts in. The
 * computer the chat runs on keeps the mode and carries it out. Nothing is said about a Masked
 * chat while that computer has not answered: the phone then knows nothing to say.
 */
export function ChatModeNotice(props: {
  readonly environmentId: EnvironmentId;
  /** Null for a chat that has not been sent yet. */
  readonly threadRef: ScopedThreadRef | null;
  readonly projectId: ProjectId;
  /** The draft whose choice is kept, for a chat that has not been sent yet. */
  readonly draftKey: string | null;
  /** The AI tool the chat uses, as its computer reports it. */
  readonly provider: ServerProvider | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { environmentId, threadRef, projectId, draftKey } = props;
  const chat = useChatMode({
    environmentId,
    threadRef,
    projectId,
    draftKey,
    provider: props.provider,
  });
  useTermsBlockedSheet(environmentId, chat.status);
  const { state } = chat;

  const open = () => {
    Keyboard.dismiss();
    if (threadRef !== null) {
      navigation.navigate("ThreadPrivacy", { environmentId, threadId: threadRef.threadId });
    } else if (draftKey !== null) {
      navigation.navigate("ChatMode", {
        environmentId,
        projectId,
        draftKey,
        ...(props.provider === undefined ? {} : { providerInstanceId: props.provider.instanceId }),
      });
    }
  };

  // A chat that waits to be created is neither a draft to choose for nor a chat to ask about.
  if (threadRef === null && draftKey === null) return null;
  if (termsAcceptanceBlocks(chat.status)) {
    return (
      <View className="gap-2.5 px-4 pb-3">
        <View className="gap-2.5 rounded-2xl border border-border bg-card-alt p-3.5">
          <AppText textRole="footnote" className="text-foreground">
            {m(CLOUD_MESSAGES.terms_update_required!)}
          </AppText>
          <Button
            size="compact"
            label={gt("Review the Terms of Use")}
            onPress={() => {
              Keyboard.dismiss();
              navigation.navigate("PrivacyTerms", { environmentId });
            }}
          />
        </View>
      </View>
    );
  }
  // A tool that cannot be de-identified and a folder with sealed files have notices of their own.
  if (
    state === null ||
    (state.kind === "notSending" &&
      (state.reason === "cannotConfine" || state.reason === "sealed" || state.reason === "terms"))
  ) {
    return null;
  }
  const sentence =
    state.kind === "masked"
      ? state.redacted
        ? gt("This chat is redacted: personal details are removed before it is sent.")
        : gt("This chat is masked: personal details are replaced with stand-ins before it is sent.")
      : state.kind === "notMasked"
        ? state.reason === "off"
          ? gt("De-identification is off on this computer: this chat is sent as written.")
          : gt("This chat is unmasked: it is sent as written, personal details included.")
        : state.reason === "notSetUp"
          ? gt("De-identification is not set up on this computer, so nothing is sent yet.")
          : gt("De-identification has stopped on this computer, so nothing is sent.");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sentence}
      accessibilityHint={gt("Opens this chat's privacy")}
      onPress={open}
      className="flex-row items-center gap-2 px-4 pb-3 active:opacity-70"
    >
      <SymbolView
        name={CHAT_MODE_SYMBOLS[chat.mode]}
        size={13}
        tintColorClassName="accent-icon-muted"
      />
      <AppText textRole="footnote" className="min-w-0 flex-1 text-foreground-muted">
        {sentence}
      </AppText>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-subtle" />
    </Pressable>
  );
}
