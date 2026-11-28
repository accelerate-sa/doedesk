import type { ChatPrivacyMode } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";

/**
 * Says so above the message box when a chat is not masked. The phone has no control for the
 * mode: the server the chat runs on keeps it and carries it out, and it is changed there.
 */
export function ChatModeNotice(props: { readonly mode: ChatPrivacyMode | undefined }) {
  const gt = useGT();
  if (props.mode === undefined || props.mode === "masked") return null;
  return (
    <View className="px-4 pb-3">
      <AppText textRole="footnote" className="text-foreground-muted">
        {props.mode === "unmasked"
          ? gt(
              "This chat is unmasked: it is sent as written, personal details included. Change that in DoeDesk on a computer.",
            )
          : gt(
              "This chat is redacted: personal details are removed before it is sent. Change that in DoeDesk on a computer.",
            )}
      </AppText>
    </View>
  );
}
