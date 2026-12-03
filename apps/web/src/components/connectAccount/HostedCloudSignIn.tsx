import type {
  CloudAccountFailure,
  CloudAccountSignInMethod,
  CloudAccountSignInOptions,
} from "@t3tools/shared/cloudAccount";
import { msg, useGT, useLocale } from "gt-react";
import { type FormEvent, useEffect, useEffectEvent, useState } from "react";

import { completeHostedCloudSignIn, hostedCloudAccountClient } from "../../cloud/cloudAccount";
import {
  CLOUD_MESSAGES,
  NOT_WORKED,
  UNREACHABLE,
  usePrivacyMessage,
} from "../../doedesk/privacyMessages";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

const LINK_CLASS =
  "text-xs text-muted-foreground underline decoration-current/40 underline-offset-2 hover:text-foreground";

// A new account agrees to the Terms on the computer DoeDesk is installed on, where they are shown.
const ACCOUNT_NEEDS_APP = msg(
  "Finish setting up your account in DoeDesk on your computer first, then sign in here.",
);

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
 * Signs the hosted app in to DoeDesk Cloud with a phone code or an emailed link. The session it
 * makes stays in this browser; the computers it reaches are the ones the account has connected.
 */
export function HostedCloudSignIn({ onSignedIn }: { readonly onSignedIn: () => void }) {
  const gt = useGT();
  const m = usePrivacyMessage();
  const locale = useLocale();
  const client = hostedCloudAccountClient();
  const [options, setOptions] = useState<CloudAccountSignInOptions | null>(null);
  const [chosen, setChosen] = useState<CloudAccountSignInMethod | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "enter" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");

  const messageFor = (failure: CloudAccountFailure): string => {
    if (failure.status === null) return m(UNREACHABLE);
    if (failure.code === "terms_required" || failure.code === "terms_outdated") {
      return m(ACCOUNT_NEEDS_APP);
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
    void client.signInOptions().then((answer) => {
      if (!stopped) onOptions(answer.ok ? answer.value : null);
    });
    return () => {
      stopped = true;
    };
  }, [client]);

  const finish = async (session: Parameters<typeof completeHostedCloudSignIn>[0]) => {
    await completeHostedCloudSignIn(session);
    onSignedIn();
  };

  const waiting = stage.kind === "link" ? stage : null;
  const onLinkChecked = useEffectEvent((answer: Awaited<ReturnType<typeof client.pollEmail>>) => {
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
    const timer = window.setInterval(() => {
      void client
        .pollEmail({ requestId: waiting.requestId, pollSecret: waiting.pollSecret })
        .then((answer) => {
          if (!stopped) onLinkChecked(answer);
        });
    }, 2500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [client, waiting]);

  if (options === null) return <Spinner size="md" tone="muted" aria-label={gt("Loading")} />;
  const method = chosen ?? options.methods[0] ?? "email";
  const other = options.methods.find((candidate) => candidate !== method);

  const run = async <A,>(
    request: () => Promise<{ readonly ok: true; readonly value: A } | CloudAccountFailure>,
  ): Promise<A | null> => {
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

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    const started = await run(() => client.startPhone({ phone }));
    if (started !== null) setStage({ kind: "code", requestId: started.requestId, phone });
  };

  const verify = async (requestId: string, value: string) => {
    const session = await run(() => client.verifyPhone({ requestId, code: value }));
    if (session !== null) await finish(session);
  };

  const sendLink = async (event: FormEvent) => {
    event.preventDefault();
    const started = await run(() => client.startEmail({ email, locale }));
    if (started !== null) setStage({ kind: "link", ...started, email });
  };

  return (
    <div className="grid gap-3">
      {stage.kind === "code" ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void verify(stage.requestId, code);
          }}
        >
          <p className="text-sm text-muted-foreground">
            {gt("Enter the 6-digit code sent to")}{" "}
            <bdi className="text-foreground">{stage.phone}</bdi>
          </p>
          <Input
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            maxLength={6}
            placeholder="000000"
            aria-label={gt("Verification code")}
            value={code}
            onChange={(event) => {
              const value = event.target.value.replace(/\D/g, "").slice(0, 6);
              setCode(value);
              if (value.length === 6 && !busy) void verify(stage.requestId, value);
            }}
          />
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy || code.length < 6}>
              {gt("Verify")}
            </Button>
            <button type="button" className={LINK_CLASS} onClick={startOver}>
              {gt("Use another number")}
            </button>
          </div>
        </form>
      ) : stage.kind === "link" ? (
        <div className="grid gap-2">
          <p className="flex items-center gap-2 text-sm text-foreground">
            <Spinner size="sm" tone="muted" />
            <span>
              {gt("Check your inbox and open the sign-in link sent to")} <bdi>{stage.email}</bdi>
            </span>
          </p>
          <div>
            <button type="button" className={LINK_CLASS} onClick={startOver}>
              {gt("Use another email")}
            </button>
          </div>
        </div>
      ) : method === "phone" ? (
        <form className="grid gap-3" onSubmit={(event) => void sendCode(event)}>
          <Input
            dir="ltr"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            autoFocus
            required
            // oxlint-disable-next-line t3code/no-untranslated-copy -- the shape of a Saudi mobile number
            placeholder="05X XXX XXXX"
            aria-label={gt("Mobile number")}
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy}>
              {gt("Send code")}
            </Button>
            {other === "email" ? (
              <button type="button" className={LINK_CLASS} onClick={() => setChosen("email")}>
                {gt("Use email instead")}
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <form className="grid gap-3" onSubmit={(event) => void sendLink(event)}>
          <Input
            dir="ltr"
            type="email"
            autoComplete="email"
            autoFocus
            required
            placeholder="name@example.com"
            aria-label={gt("Email address")}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy}>
              {gt("Send sign-in link")}
            </Button>
            {other === "phone" ? (
              <button type="button" className={LINK_CLASS} onClick={() => setChosen("phone")}>
                {gt("Use phone instead")}
              </button>
            ) : null}
          </div>
        </form>
      )}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
