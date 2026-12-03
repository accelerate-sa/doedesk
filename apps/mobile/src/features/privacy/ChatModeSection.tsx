import { UNMASKED_SEALED_TEXT } from "@t3tools/client-runtime/state/thread-privacy";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useEnvironmentServerConfig } from "../../state/entities";
import { CHAT_MODE_DESCRIPTIONS, CHAT_MODE_LABELS, CHAT_MODES } from "./privacy.logic";
import { CLOUD_MESSAGES } from "./privacyMessages";
import { CHAT_MODE_SYMBOLS } from "./privacySymbols";
import { type ChatMode, useChatMode } from "./useChatMode";

/** The three modes of a chat as a choice, with why one cannot be chosen where it cannot. */
export function ChatModeSection(props: { readonly chat: ChatMode }) {
  const gt = useGT();
  const m = useMessages();
  const { chat } = props;
  const footer =
    chat.control.kind === "fixed"
      ? gt(
          "De-identification is off on this computer, so every chat is sent as written. Turn it on in Settings, under Privacy.",
        )
      : chat.control.kind === "unavailable"
        ? chat.status?.acceptance?.blocked === true
          ? m(CLOUD_MESSAGES.terms_update_required!)
          : gt(
              "De-identification is not running on this computer, so nothing is sent. Set it up in Settings, under Privacy.",
            )
        : chat.control.kind === "choose" && !chat.control.deidentifies
          ? gt(
              "This computer cannot de-identify the AI tool this chat uses, so only Unmasked is sent with it.",
            )
          : chat.canChoose
            ? undefined
            : gt("This device may not change this chat's mode.");
  return (
    <ListSection
      title={gt("Chat mode", { $context: "heading: how a chat is sent to the AI company" })}
      footer={footer}
    >
      {CHAT_MODES.map((mode, index) => (
        <ListChoiceRow
          key={mode}
          label={m(CHAT_MODE_LABELS[mode])}
          description={
            mode === "unmasked" && chat.sealedFolder
              ? m(UNMASKED_SEALED_TEXT)
              : m(CHAT_MODE_DESCRIPTIONS[mode])
          }
          leading={
            <View className="size-6 items-center justify-center">
              <SymbolView
                name={CHAT_MODE_SYMBOLS[mode]}
                size={18}
                tintColorClassName="accent-icon"
              />
            </View>
          }
          selected={mode === chat.mode}
          separated={index > 0}
          disabled={!chat.canChoose}
          onPress={() => chat.choose(mode)}
        />
      ))}
    </ListSection>
  );
}

type DraftModeTarget = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly draftKey: string;
  readonly providerInstanceId?: string;
};

/** The mode of a chat that has not been sent yet: the sheet its notice opens. */
export function ChatModeSheet({ route }: StaticScreenProps<DraftModeTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const { environmentId, projectId, draftKey, providerInstanceId } = route.params;
  const provider = useEnvironmentServerConfig(environmentId)?.providers.find(
    (candidate) => candidate.instanceId === providerInstanceId,
  );
  const chat = useChatMode({ environmentId, threadRef: null, projectId, draftKey, provider });
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt("Privacy in this chat")} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <ChatModeSection chat={chat} />
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
