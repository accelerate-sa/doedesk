import { useNavigation } from "@react-navigation/native";
import { reportAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useCloudAuth } from "../cloud/cloudAccount";
import { signOutOfCloudAccount } from "../cloud/cloudAccountService";
import { CloudSignIn } from "../cloud/CloudSignIn";
import { ConnectComputersSection } from "../cloud/ConnectComputersSection";
import { ConnectTransitNotice } from "../cloud/ConnectTransitNotice";
import { refreshManagedRelayEnvironments } from "../cloud/managedRelayState";
import { hasCloudPublicConfig } from "../cloud/publicConfig";

// Without a relay to reach the app has no entry point here and appLinking drops the deep link.
export function SettingsAuthRouteScreen() {
  return hasCloudPublicConfig() ? <ConfiguredSettingsAuthRouteScreen /> : null;
}

/**
 * The DoeDesk account on this phone: where it signs in, and once it has, the computers the
 * account can reach through DoeDesk Connect.
 */
function ConfiguredSettingsAuthRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { isLoaded, isSignedIn, label } = useCloudAuth();
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    const result = await settlePromise(signOutOfCloudAccount);
    reportAtomCommandResult(result, { label: "cloud account sign-out" });
    setSigningOut(false);
    if (result._tag === "Success") navigation.goBack();
  };

  const confirmSignOut = () => {
    Dialog.confirm({
      title: gt("Sign out of DoeDesk?"),
      message: gt(
        "Computers this device reaches through {product} are removed from it. Computers you paired directly stay.",
        { product: "DoeDesk Connect" },
      ),
      confirmText: gt("Sign out"),
      destructive: true,
      onConfirm: () => void signOut(),
    });
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={isSignedIn ? gt("DoeDesk account") : gt("Sign in to DoeDesk")}
        onClose={() => navigation.goBack()}
        refresh={
          isSignedIn
            ? {
                accessibilityLabel: gt("Refresh computers"),
                onPress: refreshManagedRelayEnvironments,
              }
            : undefined
        }
      />
      <ScrollView
        nestedScrollEnabled
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          gap: 20,
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        {!isLoaded ? (
          <View className="items-center py-8">
            <AppActivityIndicator accessibilityLabel={gt("Loading…")} />
          </View>
        ) : isSignedIn ? (
          <>
            <ListSection>
              <ListRowLayout
                icon="person.crop.circle"
                label={label === null ? gt("Signed in") : `⁦${label}⁩`}
                description={gt("Signed in to DoeDesk Cloud and {product}", {
                  product: "DoeDesk Connect",
                })}
              />
            </ListSection>
            <ConnectComputersSection />
            <ConnectTransitNotice />
            <ListSection>
              <ListActionRow
                tone="danger"
                label={gt("Sign out")}
                loading={signingOut}
                onPress={confirmSignOut}
              />
            </ListSection>
          </>
        ) : (
          <>
            <Text className="px-2 text-sm leading-normal text-foreground-muted">
              {gt(
                "One DoeDesk account covers DoeDesk Cloud and {product}. Sign in to reach your computers from this device.",
                { product: "DoeDesk Connect" },
              )}
            </Text>
            <ListSection>
              <View className="px-4 py-4">
                <CloudSignIn />
              </View>
            </ListSection>
            <ConnectTransitNotice />
          </>
        )}
      </ScrollView>
    </View>
  );
}
