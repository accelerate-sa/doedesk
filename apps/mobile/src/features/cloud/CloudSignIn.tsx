import { reportAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import type {
  CloudAccountAnswer,
  CloudAccountFailure,
  CloudAccountSession,
  CloudAccountSignInMethod,
  CloudAccountSignInOptions,
} from "@t3tools/shared/cloudAccount";
import { msg, useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { CLOUD_MESSAGES, NOT_WORKED } from "../privacy/privacyMessages";
import { cloudAccountClient, cloudAccountSource } from "./cloudAccount";

const CLOUD_UNREACHABLE = msg(
  "Could not reach DoeDesk Cloud. Check your internet connection and try again.",
);

// A new account agrees to the Terms on the computer DoeDesk is installed on, where they are shown.
const ACCOUNT_NEEDS_COMPUTER = msg(
  "Finish setting up your account in DoeDesk on your computer first, then sign in here.",
);

const LINK_POLL_INTERVAL_MS = 2_500;

type Stage =
  | { readonly kind: "enter" }
  | { readonly kind: "code"; readonly requestId: string; readonly phone: string }
  | {
      readonly kind: "link";
      readonly requestId: string;
      readonly pollSecret: string;
      readonly email: string;
    };

/**
 * Signs this phone in to DoeDesk Cloud with a phone code or an emailed link. The session it
 * makes stays on this phone; the computers it reaches are the ones the account has connected.
 */
export function CloudSignIn(props: { readonly onSignedIn?: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [options, setOptions] = useState<CloudAccountSignInOptions | null>(null);
  const [chosen, setChosen] = useState<CloudAccountSignInMethod | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "enter" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  // The timer and the button may both learn that the link was opened; the sign-in is kept once.
  const signedIn = useRef(false);

  const messageFor = (failure: CloudAccountFailure): string => {
    if (failure.status === null) return m(CLOUD_UNREACHABLE);
    if (failure.code === "terms_required" || failure.code === "terms_outdated") {
      return m(ACCOUNT_NEEDS_COMPUTER);
    }
    const known = failure.code === null ? undefined : CLOUD_MESSAGES[failure.code];
    return known === undefined ? failure.message || m(NOT_WORKED) : m(known);
  };

  const onOptions = useEffectEvent((next: CloudAccountSignInOptions | null) => {
    // Email works everywhere, so it is the answer when DoeDesk Cloud cannot be asked.
    setOptions(next ?? { methods: ["email"], signUpAvailable: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks DoeDesk Cloud once which ways this person may sign in
  useEffect(() => {
    let stopped = false;
    void cloudAccountClient.signInOptions().then((answer) => {
      if (!stopped) onOptions(answer.ok ? answer.value : null);
    });
    return () => {
      stopped = true;
    };
  }, []);

  const finish = async (session: CloudAccountSession) => {
    if (signedIn.current) return;
    signedIn.current = true;
    // A session the secure store refused still stands until the app closes.
    const kept = await settlePromise(() => cloudAccountSource.signIn(session));
    reportAtomCommandResult(kept, { label: "cloud account sign-in" });
    props.onSignedIn?.();
  };

  const waiting = stage.kind === "link" ? stage : null;
  const onLinkChecked = useEffectEvent((answer: CloudAccountAnswer<CloudAccountSession | null>) => {
    if (answer.ok) {
      if (answer.value !== null) void finish(answer.value);
      return;
    }
    // A missed check is retried by the next tick; an answer ends the wait.
    if (answer.status === null) return;
    setError(messageFor(answer));
    setStage({ kind: "enter" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer asks DoeDesk Cloud whether the emailed link was opened, for as long as this form waits on one
  useEffect(() => {
    if (waiting === null) return;
    let stopped = false;
    const timer = setInterval(() => {
      void cloudAccountClient
        .pollEmail({ requestId: waiting.requestId, pollSecret: waiting.pollSecret })
        .then((answer) => {
          if (!stopped) onLinkChecked(answer);
        });
    }, LINK_POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [waiting]);

  if (options === null) {
    return (
      <View className="items-center py-4">
        <AppActivityIndicator accessibilityLabel={gt("Loading…")} />
      </View>
    );
  }
  const method = chosen ?? options.methods[0] ?? "email";

  const run = async <A,>(request: () => Promise<CloudAccountAnswer<A>>): Promise<A | null> => {
    setBusy(true);
    setError(null);
    const answer = await request();
    setBusy(false);
    if (!answer.ok) {
      setError(messageFor(answer));
      return null;
    }
    return answer.value;
  };

  const startOver = () => {
    setStage({ kind: "enter" });
    setCode("");
    setError(null);
  };

  const sendCode = async () => {
    const sentTo = phone.trim();
    const started = await run(() => cloudAccountClient.startPhone({ phone: sentTo }));
    if (started !== null) {
      setCode("");
      setStage({ kind: "code", requestId: started.requestId, phone: sentTo });
    }
  };

  const verify = async (requestId: string, value: string) => {
    const session = await run(() => cloudAccountClient.verifyPhone({ requestId, code: value }));
    if (session !== null) await finish(session);
  };

  const sendLink = async () => {
    const sentTo = email.trim();
    const started = await run(() => cloudAccountClient.startEmail({ email: sentTo, locale }));
    if (started !== null) setStage({ kind: "link", ...started, email: sentTo });
  };

  const checkLink = async (request: {
    readonly requestId: string;
    readonly pollSecret: string;
  }) => {
    setBusy(true);
    setError(null);
    const answer = await cloudAccountClient.pollEmail(request);
    setBusy(false);
    if (!answer.ok) {
      setError(messageFor(answer));
      // An answer ends the wait; a check that never reached DoeDesk Cloud can be made again.
      if (answer.status !== null) setStage({ kind: "enter" });
      return;
    }
    if (answer.value === null) {
      setError(gt("Not signed in yet. Open the link in the email, then check again."));
      return;
    }
    await finish(answer.value);
  };

  return (
    <View className="gap-3">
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
            {gt("Enter the 6-digit code sent to {phone}.", { phone: `⁦${stage.phone}⁩` })}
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
              if (digits.length === 6 && !busy) void verify(stage.requestId, digits);
            }}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={code.length !== 6}
              loading={busy}
              label={gt("Verify")}
              onPress={() => void verify(stage.requestId, code)}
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
              email: `⁦${stage.email}⁩`,
            })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              loading={busy}
              label={gt("I opened the link")}
              onPress={() => void checkLink(stage)}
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
      ) : method === "phone" ? (
        <>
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
          <Button
            fullWidth
            tone="primary"
            loading={busy}
            disabled={phone.trim().length === 0}
            label={gt("Send code")}
            onPress={() => void sendCode()}
          />
        </>
      ) : (
        <>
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
          <Button
            fullWidth
            tone="primary"
            loading={busy}
            disabled={email.trim().length === 0}
            label={gt("Send link")}
            onPress={() => void sendLink()}
          />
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
