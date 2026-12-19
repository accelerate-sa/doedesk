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
import { useCloudAuth } from "./cloudAccount";
import { signOutOfCloudAccount } from "./cloudAccountService";
import { CloudSignIn } from "./CloudSignIn";
import { ConnectComputersSection } from "./ConnectComputersSection";
import { ConnectTransitNotice } from "./ConnectTransitNotice";
import { refreshManagedRelayEnvironments } from "./managedRelayState";

/**
 * The DoeDesk account on this phone: where it signs in, and once it has, the computers the
 * account can reach through DoeDesk Connect.
 */
export function AccountView({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { isLoaded, isSignedIn, label } = useCloudAuth();
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    const result = await settlePromise(signOutOfCloudAccount);
    reportAtomCommandResult(result, { label: "cloud account sign-out" });
    setSigningOut(false);
    if (result._tag === "Success") onClose();
  };

  const confirmSignOut = () => {
    Dialog.confirm({
      title: gt`Sign out of DoeDesk?`,
      message: gt`Computers this device reaches through ${{ product: "DoeDesk Connect" }} are removed from it. Computers you paired directly stay.`,
      confirmText: gt`Sign out`,
      destructive: true,
      onConfirm: () => void signOut(),
    });
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={isSignedIn ? gt`DoeDesk account` : gt`Sign in to DoeDesk`}
        onClose={onClose}
        refresh={
          isSignedIn
            ? {
                accessibilityLabel: gt`Refresh computers`,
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
            <AppActivityIndicator accessibilityLabel={gt`Loading…`} />
          </View>
        ) : isSignedIn ? (
          <>
            <ListSection>
              <ListRowLayout
                icon="person.crop.circle"
                label={label === null ? gt`Signed in` : `⁦${label}⁩`}
                description={gt`Signed in to DoeDesk Cloud and ${{ product: "DoeDesk Connect" }}`}
              />
            </ListSection>
            <ConnectComputersSection />
            <ConnectTransitNotice />
            <ListSection>
              <ListActionRow
                tone="danger"
                label={gt`Sign out`}
                loading={signingOut}
                onPress={confirmSignOut}
              />
            </ListSection>
          </>
        ) : (
          <>
            <Text className="px-2 text-sm leading-normal text-foreground-muted">
              {gt`One DoeDesk account covers DoeDesk Cloud and ${{ product: "DoeDesk Connect" }}. Sign in to reach your computers from this device.`}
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
