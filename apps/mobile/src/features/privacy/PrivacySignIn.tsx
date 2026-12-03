import type {
  EnvironmentId,
  PrivacyAccountDeleted,
  PrivacyLocale,
  PrivacySignInMethod,
  PrivacySignInPurpose,
  PrivacySignInRequest,
  PrivacySignInResult,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { usePrivacyActions, useSignInOptions } from "../../state/privacy";
import { ConsentCheckbox, ConsentLanguageSwitch, ConsentSentence } from "./ConsentText";
import { CONSENT_WORDS, consentLocaleOf, SIGNUP_WORDING_ID } from "./consentWords";
import {
  cloudAnswerMessage,
  LEGAL_UNKNOWN,
  SIGN_UP_UNAVAILABLE,
  UNREACHABLE,
} from "./privacyMessages";

type Stage =
  | { readonly kind: "enter" }
  | { readonly kind: "code"; readonly requestId: string; readonly phone: string }
  | { readonly kind: "link"; readonly requestId: string; readonly email: string };

/**
 * Signs a computer in to DoeDesk Cloud from the phone. The account is that computer's: the
 * phone hands it the number or address and the code, and never holds the sign-in itself. A
 * first sign-in creates the account, so the form shows the notice and the Terms checkbox and
 * sends what it showed. For `deleteAccount` the sign-in only proves who asks.
 */
export function PrivacySignIn(props: {
  readonly environmentId: EnvironmentId;
  readonly purpose?: PrivacySignInPurpose;
  readonly onDeleted?: (deleted: PrivacyAccountDeleted) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const purpose = props.purpose ?? "signIn";
  const actions = usePrivacyActions(props.environmentId);
  const { options, refresh } = useSignInOptions(props.environmentId);
  const appLocale = consentLocaleOf(useLocale());
  const [chosenLocale, setChosenLocale] = useState<PrivacyLocale | null>(null);
  const locale = chosenLocale ?? appLocale;
  const words = CONSENT_WORDS[locale];
  const [chosen, setChosen] = useState<PrivacySignInMethod | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "enter" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [ticked, setTicked] = useState(false);
  // Deleting an account asks for agreement only if DoeDesk Cloud will not sign in without it.
  const [agreementDemanded, setAgreementDemanded] = useState(false);
  const asksAgreement = purpose === "signIn" || agreementDemanded;

  if (options === null) {
    return <Text className="text-sm text-foreground-muted">{gt("Loading…")}</Text>;
  }
  const { legal } = options;
  const method = chosen ?? options.methods[0] ?? "email";

  const run = async (payload: PrivacySignInRequest): Promise<PrivacySignInResult | null> => {
    setBusy(true);
    setError(null);
    const result = await actions.signIn(payload);
    setBusy(false);
    if (result === null) {
      setError(m(UNREACHABLE));
      return null;
    }
    if (result.deleted != null) props.onDeleted?.(result.deleted);
    if (!result.ok) {
      if (result.code === "terms_required") {
        setAgreementDemanded(true);
        setError(words.tickFirst);
      } else {
        setError(cloudAnswerMessage(result, m));
      }
      return null;
    }
    return result;
  };

  // What the person agreed to is what the form showed: these versions, in this language.
  const acceptance =
    asksAgreement && ticked && legal !== null
      ? {
          acceptance: {
            termsVersion: legal.terms.version,
            privacyVersion: legal.privacy.version,
            locale,
            wordingId: SIGNUP_WORDING_ID,
          },
        }
      : {};
  const refuseUnticked = (): boolean => {
    if (!asksAgreement || ticked) return false;
    setError(words.tickFirst);
    return true;
  };

  const sendCode = async () => {
    if (refuseUnticked()) return;
    const sentTo = phone.trim();
    const result = await run({ step: "phoneStart", phone: sentTo, purpose, ...acceptance });
    if (result?.requestId) {
      setCode("");
      setStage({ kind: "code", requestId: result.requestId, phone: sentTo });
    }
  };
  const sendLink = async () => {
    if (refuseUnticked()) return;
    const sentTo = email.trim();
    const result = await run({ step: "emailStart", email: sentTo, locale, purpose, ...acceptance });
    if (result?.requestId) setStage({ kind: "link", requestId: result.requestId, email: sentTo });
  };
  const checkLink = async (requestId: string) => {
    const result = await run({ step: "emailCheck", requestId });
    if (result !== null && !result.signedIn && result.deleted == null) {
      setError(gt("Not signed in yet. Open the link in the email, then check again."));
    }
  };
  // The box is empty every time the form is shown again.
  const startOver = () => {
    setError(null);
    setTicked(false);
    setStage({ kind: "enter" });
  };

  if (asksAgreement && legal === null) {
    return (
      <View className="gap-3">
        <Text className="text-sm leading-normal text-foreground-muted">{m(LEGAL_UNKNOWN)}</Text>
        <Button size="compact" label={gt("Try again")} onPress={refresh} />
      </View>
    );
  }

  return (
    <View className="gap-3">
      {purpose === "signIn" && !options.signUpAvailable && stage.kind === "enter" ? (
        <Text className="text-sm leading-normal text-foreground">{m(SIGN_UP_UNAVAILABLE)}</Text>
      ) : null}
      {stage.kind === "enter" && options.methods.length > 1 ? (
        <SegmentedControl
          size="compact"
          selected={method}
          onSelect={(next) => {
            setChosen(next);
            setError(null);
          }}
          options={[
            { value: "phone", label: gt("Phone", { $context: "sign in with a mobile number" }) },
            { value: "email", label: gt("Email", { $context: "sign in with an email address" }) },
          ]}
        />
      ) : null}
      {stage.kind === "code" ? (
        <>
          <Text className="text-sm leading-normal text-foreground">
            {gt("Enter the 6-digit code sent to {phone}.", { phone: `\u2066${stage.phone}\u2069` })}
          </Text>
          <TextInput
            accessibilityLabel={gt("Verification code")}
            autoFocus
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChangeText={(value) => {
              const digits = value.replace(/\D/gu, "");
              setCode(digits);
              if (digits.length === 6 && !busy) {
                void run({ step: "phoneVerify", requestId: stage.requestId, code: digits });
              }
            }}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={code.length !== 6}
              loading={busy}
              label={gt("Verify")}
              onPress={() => void run({ step: "phoneVerify", requestId: stage.requestId, code })}
            />
            <Button
              size="compact"
              tone="text"
              disabled={busy}
              label={gt("Use another number")}
              onPress={startOver}
            />
          </View>
        </>
      ) : stage.kind === "link" ? (
        <>
          <Text className="text-sm leading-normal text-foreground">
            {gt("Check your inbox and open the sign-in link sent to {email}.", {
              email: `\u2066${stage.email}\u2069`,
            })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              loading={busy}
              label={gt("I opened the link")}
              onPress={() => void checkLink(stage.requestId)}
            />
            <Button
              size="compact"
              tone="text"
              disabled={busy}
              label={gt("Use another email")}
              onPress={startOver}
            />
          </View>
        </>
      ) : (
        <>
          {method === "phone" ? (
            <TextInput
              accessibilityLabel={gt("Mobile number")}
              // oxlint-disable-next-line t3code/no-untranslated-copy -- the shape of a number, not words
              placeholder="+966 5X XXX XXXX"
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              autoComplete="tel"
              value={phone}
              onChangeText={setPhone}
            />
          ) : (
            <TextInput
              accessibilityLabel={gt("Email", { $context: "sign in with an email address" })}
              placeholder="name@example.com"
              keyboardType="email-address"
              textContentType="emailAddress"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect={false}
              value={email}
              onChangeText={setEmail}
            />
          )}
          {asksAgreement ? (
            <View className="gap-3">
              <ConsentSentence
                parts={words.notice}
                locale={locale}
                legal={legal}
                className="text-xs text-foreground-muted"
              />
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
              {appLocale === "ar" || chosenLocale !== null ? (
                <ConsentLanguageSwitch locale={locale} onChange={setChosenLocale} />
              ) : null}
            </View>
          ) : null}
          {method === "phone" ? (
            <Button
              fullWidth
              tone="primary"
              loading={busy}
              disabled={phone.trim().length === 0}
              label={asksAgreement ? words.sendCode : gt("Send code")}
              onPress={() => void sendCode()}
            />
          ) : (
            <Button
              fullWidth
              tone="primary"
              loading={busy}
              disabled={email.trim().length === 0}
              label={asksAgreement ? words.sendLink : gt("Send link")}
              onPress={() => void sendLink()}
            />
          )}
        </>
      )}
      {error === null ? null : (
        <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
          {error}
        </Text>
      )}
    </View>
  );
}
