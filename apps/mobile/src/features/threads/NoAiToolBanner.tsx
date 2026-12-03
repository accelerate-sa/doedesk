import { StackActions, useNavigation } from "@react-navigation/native";
import { AuthProvidersManageScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { noAiToolAction } from "./noAiTool";

/**
 * Shown above a composer whose computer has no AI tool that can answer. Its button opens that
 * computer's AI accounts, where Claude is installed and signed in. Renders nothing otherwise.
 */
export function NoAiToolBanner({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigation = useNavigation();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const config = useEnvironmentServerConfig(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const action = noAiToolAction({
    config,
    connected: presentation?.connection.phase === "connected",
    canManageProviders,
  });
  if (action === null) return null;
  return (
    <View className="mb-2 gap-3 rounded-2xl border border-border bg-card px-3.5 py-3">
      <View className="flex-row items-start gap-3">
        <View className="pt-0.5">
          <SymbolView name="cable.connector" size={16} tintColorClassName="accent-icon-muted" />
        </View>
        <View accessible accessibilityRole="alert" className="min-w-0 flex-1 gap-0.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {gt("Connect an AI tool to start chatting")}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt("Claude, ChatGPT, or Gemini answers your messages here.")}
          </Text>
        </View>
      </View>
      <Button
        tone="primary"
        size="compact"
        label={action === "setUpClaude" ? gt("Set up Claude") : gt("Open AI accounts")}
        onPress={() =>
          navigation.dispatch(
            StackActions.push("SettingsProviderAccounts", {
              environmentId: String(environmentId),
            }),
          )
        }
      />
    </View>
  );
}
