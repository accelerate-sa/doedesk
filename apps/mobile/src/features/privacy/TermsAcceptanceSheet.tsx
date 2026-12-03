import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PrivacyLocale,
  type PrivacyStatus,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { usePrivacyActions, usePrivacyStatus } from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { ConsentCheckbox, ConsentLanguageSwitch } from "./ConsentText";
import { CONSENT_WORDS, consentLocaleOf, TERMS_SHEET_WORDING_ID } from "./consentWords";
import { termsAcceptanceBlocks, termsAcceptanceDue } from "./privacy.logic";
import {
  CLOUD_MESSAGES,
  cloudAnswerMessage,
  LEGAL_UNKNOWN,
  NOT_ALLOWED,
  UNREACHABLE,
} from "./privacyMessages";

type TermsTarget = { readonly environmentId: EnvironmentId };

// A computer's sheet is put up once each time the app runs; its notice in the chat stays.
const presented = new Set<string>();

/**
 * Puts the Terms sheet up when the computer a screen reads says DoeDesk Cloud refuses its
 * account's requests until the account accepts. Asked once for a computer each time the app
 * runs: after that the notice where the status is read leads back to it.
 */
export function useTermsBlockedSheet(
  environmentId: EnvironmentId | null,
  status: PrivacyStatus | null,
): void {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const blocked = environmentId !== null && focused && termsAcceptanceBlocks(status);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- presents a route when the computer's own status, read from its server, says its account is refused
  useEffect(() => {
    if (!blocked || environmentId === null || presented.has(environmentId)) return;
    presented.add(environmentId);
    navigation.navigate("PrivacyTerms", { environmentId });
  }, [blocked, environmentId, navigation]);
}

/**
 * Asks the account a computer is signed in with to accept the Terms of Use: an account from
 * before the checkbox existed, or one whose acceptance is for an older version. The phone
 * records the acceptance on that computer, which sends it to DoeDesk Cloud.
 */
export function TermsAcceptanceSheet({ route }: StaticScreenProps<TermsTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = route.params;
  const { status, loading } = usePrivacyStatus(environmentId);
  const actions = usePrivacyActions(environmentId);
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const appLocale = consentLocaleOf(useLocale());
  const [chosenLocale, setChosenLocale] = useState<PrivacyLocale | null>(null);
  const locale = chosenLocale ?? appLocale;
  const words = CONSENT_WORDS[locale];
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => navigation.goBack();

  const legal = status?.legal ?? null;
  const due = status !== null && termsAcceptanceDue(status);
  // No earlier acceptance: the account is from before DoeDesk had these documents.
  const first = (status?.acceptance?.termsVersion ?? null) === null;

  const accept = async () => {
    if (legal === null) return;
    setBusy(true);
    setError(null);
    const result = await actions.account({
      action: "accept",
      acceptance: {
        termsVersion: legal.terms.version,
        privacyVersion: legal.privacy.version,
        locale,
        wordingId: TERMS_SHEET_WORDING_ID,
      },
    });
    setBusy(false);
    if (result === null) {
      setError(m(UNREACHABLE));
      return;
    }
    if (result.ok) {
      close();
      return;
    }
    setError(cloudAnswerMessage(result, m));
    // The documents changed under the sheet: the links are new, so the box is empty again.
    if (result.code === "terms_outdated") setTicked(false);
  };

  const signOut = async () => {
    setBusy(true);
    setError(null);
    const result = await actions.configure({ mode: "unconfigured" });
    setBusy(false);
    if (result === null) {
      setError(m(UNREACHABLE));
      return;
    }
    if (result.ok) close();
    else setError(result.message ?? m(UNREACHABLE));
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={first ? words.sheetFirstName : words.sheetUpdatedName} onClose={close} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {status === null ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              {loading ? gt("Loading…") : m(UNREACHABLE)}
            </Text>
          ) : !due ? (
            <Text className="pt-2 text-sm leading-normal text-foreground-muted">
              {gt("This computer's account has accepted the current Terms of Use.")}
            </Text>
          ) : (
            <>
              <Text
                className="text-sm leading-normal text-foreground-muted"
                style={{ writingDirection: locale === "ar" ? "rtl" : "ltr" }}
              >
                {first ? words.sheetFirstLead : words.sheetUpdatedLead}
              </Text>
              {status.acceptance?.blocked === true ? (
                <Text className="text-sm leading-normal text-foreground">
                  {m(CLOUD_MESSAGES.terms_update_required!)}
                </Text>
              ) : null}
              {!allowed ? (
                <Text className="text-sm leading-normal text-foreground">{m(NOT_ALLOWED)}</Text>
              ) : legal === null ? (
                <Text className="text-sm leading-normal text-foreground-muted">
                  {m(LEGAL_UNKNOWN)}
                </Text>
              ) : (
                <ConsentCheckbox
                  checked={ticked}
                  onChange={(next) => {
                    setTicked(next);
                    setError(null);
                  }}
                  parts={words.checkbox}
                  locale={locale}
                  legal={legal}
                />
              )}
              {appLocale === "ar" || chosenLocale !== null ? (
                <ConsentLanguageSwitch locale={locale} onChange={setChosenLocale} />
              ) : null}
              {error === null ? null : (
                <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                  {error}
                </Text>
              )}
              {allowed ? (
                <View className="gap-2 pt-1">
                  <Button
                    fullWidth
                    tone="primary"
                    loading={busy}
                    disabled={!ticked || legal === null}
                    label={words.agreeAndContinue}
                    onPress={() => void accept()}
                  />
                  <Button
                    fullWidth
                    tone="text"
                    disabled={busy}
                    label={words.signOut}
                    onPress={() => void signOut()}
                  />
                </View>
              ) : null}
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
