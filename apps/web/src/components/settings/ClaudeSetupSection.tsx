import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderAuthState,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon, CopyIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { m } from "~/i18n/messages";
import { isWebUrl } from "../../browser/webUrl";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForQuerySettled } from "../../state/waitForQuerySettled";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  claudeCodeField,
  claudeSetupStep,
  claudeSignInPage,
  claudeUpdateVersion,
} from "./ClaudeSetupSection.logic";
import { CodexWelcomeCard } from "./CodexSetupSection";
import { settleAuthorizationPage, settleProviderInstall } from "./CodexSetupSection.logic";
import { InstallProgressBar } from "./ProviderSetupSection";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsRow } from "./settingsLayout";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false } as const;
const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);

interface ClaudeSetupSectionProps {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
  readonly enabled: boolean;
  readonly readOnly?: boolean;
  readonly presentation?: "settings" | "onboarding";
  readonly displayName?: string | undefined;
  /** Named when asking before a sign-out or a removal. */
  readonly environmentLabel?: string | undefined;
}

/**
 * Installs Claude and signs it in without a terminal: the server downloads the program, and the
 * sign-in runs in the browser. Onboarding and the chat show it as one card; Settings shows the
 * program and the account as two rows.
 */
export function ClaudeSetupSection(props: ClaudeSetupSectionProps) {
  return <ClaudeSetup key={`${props.environmentId}:${props.instanceId}`} {...props} />;
}

function ClaudeSetup({
  environmentId,
  instanceId,
  provider,
  enabled,
  readOnly = false,
  presentation = "settings",
  displayName,
  environmentLabel,
}: ClaudeSetupSectionProps) {
  const gt = useGT();
  const target = { environmentId, input: { instanceId } };
  const authQuery = useEnvironmentQuery(serverEnvironment.providerAuthState(target), useMessages());
  const installQuery = useEnvironmentQuery(
    serverEnvironment.providerInstallState(target),
    useMessages(),
  );
  const auth = authQuery.data;
  const installation = installQuery.data;
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, COMMAND_OPTIONS);
  const respondAuth = useAtomCommand(serverEnvironment.respondProviderAuth, COMMAND_OPTIONS);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, COMMAND_OPTIONS);
  const logoutAuth = useAtomCommand(serverEnvironment.logoutProviderAuth, COMMAND_OPTIONS);
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, COMMAND_OPTIONS);
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, COMMAND_OPTIONS);
  const removeInstall = useAtomCommand(
    serverEnvironment.removeProviderInstallation,
    COMMAND_OPTIONS,
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, COMMAND_OPTIONS);
  // Claude's sign-in returns to the computer that runs it, so only a browser on that computer
  // finishes by itself. Any other browser signs in on a page that shows a code to paste.
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const local = httpBaseUrl !== null && isLoopbackHost(new URL(httpBaseUrl).hostname);

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [awaitingSignIn, setAwaitingSignIn] = useState(false);
  // The sign-in the person moved to a code, where the browser could have finished by itself.
  const [codeFlowId, setCodeFlowId] = useState<string | null>(null);
  const [codeDraft, setCodeDraft] = useState({ flowId: "", value: "" });
  const [copiedFlowId, setCopiedFlowId] = useState<string | null>(null);
  const codeFormId = useId();
  // The setup this client started. Signing in once the install lands and opening the page once
  // the flow waits belong to it alone, so Cancel, a new attempt, or unmounting stop them.
  const operation = useRef<AbortController | null>(null);
  const beginOperation = () => {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    return controller.signal;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight setup AbortController on unmount
  useEffect(() => () => operation.current?.abort(), []);

  const authenticated = provider?.auth.status === "authenticated";
  if (
    awaitingSignIn &&
    (authenticated || auth?.phase === "failed" || auth?.phase === "cancelled")
  ) {
    setAwaitingSignIn(false);
  }
  // A sign-in can end on another client or with a pasted code, so the provider is checked again
  // from here instead of from the click that started it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to check Claude again once the sign-in flow succeeds
  useEffect(() => {
    if (awaitingSignIn && auth?.phase === "succeeded") {
      void refreshProviders({ environmentId, input: { instanceId } });
    }
  }, [awaitingSignIn, auth?.phase, refreshProviders, environmentId, instanceId]);

  const step = claudeSetupStep({ provider, installation, auth, awaitingSignIn });
  const waiting = step === "signingIn" && auth?.phase === "waiting";
  const page = claudeSignInPage({
    auth: waiting ? auth : null,
    local,
    preferCode: codeFlowId !== null && codeFlowId === auth?.flowId,
  });
  const url = page?.url ?? null;
  const codeField = page?.byCode ? claudeCodeField(auth) : null;
  const code = codeDraft.flowId === auth?.flowId ? codeDraft.value : "";
  const updateVersion = claudeUpdateVersion(installation);
  const queryError = authQuery.error ?? installQuery.error;
  const unavailable = readOnly || !enabled || pending || queryError !== null;
  const busy = pending || step === "installing" || step === "signingIn";
  const consoleMethod = auth?.methods?.find((method) => method.id === "console");
  const name = displayName || provider?.displayName || "Claude";
  const computer = environmentLabel ?? gt("this computer");

  const run = async <A, E>(
    request: () => Promise<AtomCommandResult<A, E>>,
    onSuccess?: (value: A) => void,
  ) => {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const settled = await settlePromise(request);
    pendingRef.current = false;
    setPending(false);
    if (settled._tag === "Failure") {
      setError(gt("Claude setup failed. Try again."));
      return false;
    }
    const result = settled.value;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt("Claude setup failed. Try again."),
        );
      }
      return false;
    }
    onSuccess?.(result.value);
    return true;
  };

  const openPage = async (page: string) => {
    if (!isWebUrl(page)) {
      setError(gt("This sign-in link is not a web address, so it was not opened."));
      return;
    }
    const opened = await settlePromise(() => ensureLocalApi().shell.openExternal(page));
    if (opened._tag === "Failure") {
      setError(gt("Could not open the sign-in page. Copy the link and open it in your browser."));
    }
  };

  const signIn = (methodId: string, signal: AbortSignal) =>
    run(
      () => startAuth({ environmentId, input: { instanceId, methodId } }),
      (started) => {
        setAwaitingSignIn(true);
        const flowId = started.flowId;
        // Another computer's browser cannot finish by itself, and a page opened long after the
        // click is blocked as a pop-up; the person opens it from the card instead.
        if (!local || flowId === null) return;
        const settle = (state: ProviderAuthState | null) => {
          const settled = settleAuthorizationPage(state, flowId);
          return settled
            ? (claudeSignInPage({ auth: state, local, preferCode: false })?.url ?? settled)
            : settled;
        };
        const startedPage = settle(started);
        void (
          startedPage !== undefined
            ? Promise.resolve(startedPage)
            : waitForQuerySettled({
                registry: appAtomRegistry,
                atom: serverEnvironment.providerAuthState(target),
                settle,
                signal,
              })
        ).then((ready) => {
          if (ready && !signal.aborted) void openPage(ready);
        });
      },
    );

  const install = (signal: AbortSignal, then?: () => void) =>
    run(
      () => startInstall(target),
      (started) => {
        void waitForQuerySettled({
          registry: appAtomRegistry,
          atom: serverEnvironment.providerInstallState(target),
          settle: (current) => settleProviderInstall(started, current),
          signal,
        }).then((ready) => {
          if (!ready || signal.aborted) return;
          void refreshProviders({ environmentId, input: { instanceId } });
          then?.();
        });
      },
    );

  /** Installs Claude if it is missing, then signs in. */
  const setup = (methodId = "claudeai") => {
    if (unavailable || busy || step === "missingProgram") return;
    const signal = beginOperation();
    if (step === "install") void install(signal, () => void signIn(methodId, signal));
    else void signIn(methodId, signal);
  };

  const cancel = () => {
    operation.current?.abort();
    setAwaitingSignIn(false);
    const operationId = installation?.operationId;
    const flowId = auth?.flowId;
    if (step === "installing" && operationId) {
      void run(() => cancelInstall({ environmentId, input: { instanceId, operationId } }));
    } else if (flowId) {
      void run(() => cancelAuth({ environmentId, input: { instanceId, flowId } }));
    }
  };

  const copyLink = () => {
    if (!url) return;
    const flowId = auth?.flowId ?? null;
    void writeTextToClipboard(url, {
      target: "Claude sign-in link",
      unavailableMessage: msg("Clipboard API is unavailable while copying Claude sign-in link."),
      failureMessage: msg("Failed to copy Claude sign-in link to the clipboard."),
    }).then(
      (copied) => {
        if (copied) setCopiedFlowId(flowId);
      },
      () => setError(gt("Could not copy the sign-in link.")),
    );
  };

  const submitCode = () => {
    const flowId = auth?.flowId;
    const interactionId = auth?.interaction?.id;
    const value = code.trim();
    if (!flowId || !interactionId || codeField === null || !value) return;
    void run(() =>
      respondAuth({
        environmentId,
        input: {
          instanceId,
          flowId,
          interactionId,
          response: { type: "credentials", values: { [codeField]: value } },
        },
      }),
    ).then((sent) => {
      if (sent) setCodeDraft({ flowId: "", value: "" });
    });
  };

  const signOut = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt(
        "Sign out of {provider} on {environment}? This stops running chats that share this sign-in. Chat history is kept.",
        { provider: name, environment: computer },
      ),
    );
    if (confirmed) await run(() => logoutAuth(target));
  };

  const removeRuntime = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt(
        "Remove the copy of Claude that DoeDesk downloaded to {environment}? Your sign-in and chat history are kept.",
        { environment: computer },
      ),
    );
    if (confirmed) await run(() => removeInstall(target));
  };

  const installText =
    installation?.phase === "downloading"
      ? installation.totalBytes === null
        ? gt("Downloading {downloaded} MB.", {
            downloaded: megabytes(installation.downloadedBytes),
          })
        : gt("Downloading {downloaded} MB of {total} MB.", {
            downloaded: megabytes(installation.downloadedBytes),
            total: megabytes(installation.totalBytes),
          })
      : installation?.phase === "extracting"
        ? gt("Extracting Claude.")
        : gt("Checking Claude.");
  const progress =
    installation?.phase === "downloading" &&
    installation.totalBytes !== null &&
    installation.totalBytes > 0 ? (
      <InstallProgressBar
        label={gt("Claude download")}
        value={installation.downloadedBytes}
        max={installation.totalBytes}
      />
    ) : null;
  const signInText = page
    ? page.byCode
      ? gt("Open the sign-in page, then paste the code it shows here.")
      : gt("Finish signing in in your browser.")
    : auth?.phase === "starting" || auth === null
      ? gt("Starting sign-in…")
      : gt("Finishing sign-in...");
  const signedInText = provider?.auth.email?.trim() ? (
    <T>
      Signed in as{" "}
      <RedactedSensitiveText
        value={provider.auth.email.trim()}
        ariaLabel={gt("Toggle account email visibility")}
        revealTooltip={gt("Click to reveal email")}
        hideTooltip={gt("Click to hide email")}
        className="break-all"
      />
      .
    </T>
  ) : (
    gt("Signed in to Claude.")
  );
  const failure =
    error ??
    queryError ??
    (step !== "installing" && installation?.phase === "failed" ? installation.message : null) ??
    (step !== "signingIn" && auth?.phase === "failed" ? auth.message : null);
  const retrying =
    step === "install"
      ? installation?.phase === "failed" || installation?.phase === "cancelled"
      : auth?.phase === "failed" || auth?.phase === "cancelled";

  const openSignInButton = (
    <Button
      size="sm"
      variant={local ? "outline" : "default"}
      disabled={!url || readOnly}
      onClick={() => {
        if (url) void openPage(url);
      }}
    >
      <T>Open sign-in page</T>
    </Button>
  );
  // Shown under the sign-in: the link for another browser, and the code where the page shows one.
  const signInHelp = page ? (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <Button size="xs" variant="ghost-muted" disabled={!url} onClick={copyLink}>
          <CopyIcon className="size-3.5" />
          {copiedFlowId !== null && copiedFlowId === auth?.flowId
            ? gt("Link copied")
            : gt("Copy link")}
        </Button>
        {page.codeIsOptional ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={page.byCode}
            aria-controls={codeFormId}
            disabled={readOnly}
            onClick={() => {
              if (page.byCode) {
                setCodeFlowId(null);
                return;
              }
              setCodeFlowId(auth?.flowId ?? null);
              void openPage(page.codeUrl);
            }}
          >
            <T>Sign in with a code instead</T>
            <ChevronRightIcon
              aria-hidden
              className={page.byCode ? "size-3 rotate-90" : "size-3 rtl:rotate-180"}
            />
          </Button>
        ) : null}
      </div>
      {codeField !== null ? (
        <form
          id={codeFormId}
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          onSubmit={(event) => {
            event.preventDefault();
            submitCode();
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              dir="ltr"
              size="sm"
              aria-label={gt("Code from the sign-in page")}
              placeholder={gt("Paste the code")}
              autoComplete="off"
              value={code}
              maxLength={16_384}
              disabled={pending || readOnly}
              onChange={(event) =>
                setCodeDraft({ flowId: auth?.flowId ?? "", value: event.target.value })
              }
            />
          </div>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={pending || readOnly || !code.trim()}
          >
            <T>Continue</T>
          </Button>
        </form>
      ) : null}
    </div>
  ) : null;
  const cancelButton = (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={
        pending || readOnly || (step === "installing" ? !installation?.operationId : !auth?.flowId)
      }
      onClick={cancel}
    >
      <T>Cancel</T>
    </Button>
  );

  if (presentation === "onboarding") {
    return (
      <CodexWelcomeCard
        icon={
          <ProviderInstanceIcon
            driverKind={provider?.driver ?? CLAUDE_DRIVER}
            displayName={name}
            iconClassName="size-5"
          />
        }
        title={name}
        description={
          step === "installing"
            ? installText
            : step === "signingIn"
              ? signInText
              : step === "ready"
                ? signedInText
                : step === "signIn"
                  ? gt("Sign in with your Claude account.")
                  : step === "missingProgram"
                    ? gt("Claude was not found at the program path set for it in Settings.")
                    : installation?.totalBytes
                      ? gt(
                          "DoeDesk downloads Claude for you ({size} MB), then opens sign-in in your browser.",
                          { size: Math.ceil(installation.totalBytes / 1_000_000) },
                        )
                      : gt("DoeDesk downloads Claude for you, then opens sign-in in your browser.")
        }
        control={
          step === "ready" ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
              <CheckIcon className="size-3.5" />
              <T>Ready</T>
            </span>
          ) : step === "signingIn" ? (
            openSignInButton
          ) : step === "installing" ? null : (
            <Button
              size="sm"
              disabled={unavailable || busy || step === "missingProgram"}
              onClick={() => setup()}
            >
              {pending
                ? gt("Setting up...")
                : retrying
                  ? gt("Try again")
                  : step === "signIn"
                    ? gt("Sign in with Claude")
                    : gt("Set up Claude")}
            </Button>
          )
        }
        secondaryControl={
          step === "installing" || step === "signingIn" ? (
            cancelButton
          ) : step === "signIn" && consoleMethod ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={unavailable || busy}
              onClick={() => setup(consoleMethod.id)}
            >
              <T>Use an API account</T>
            </Button>
          ) : null
        }
      >
        {progress ? <div className="w-full">{progress}</div> : null}
        {signInHelp}
        {failure ? (
          <p role="alert" className="w-full text-xs text-destructive [overflow-wrap:anywhere]">
            {failure}
          </p>
        ) : null}
      </CodexWelcomeCard>
    );
  }

  const canInstall = provider?.setup?.canInstall === true;
  const managedVersion = installation?.installedVersion ?? null;
  const runtimeText =
    installation === null
      ? gt("Checking Claude.")
      : step === "installing"
        ? installText
        : updateVersion !== null
          ? gt("Update available: v{version}.", { version: updateVersion })
          : managedVersion !== null
            ? gt("Installed · v{version}.", { version: managedVersion })
            : provider?.installed
              ? gt("Installed.")
              : !canInstall
                ? gt("Claude was not found at the program path below.")
                : installation.totalBytes
                  ? gt("{size} MB download.", {
                      size: Math.ceil(installation.totalBytes / 1_000_000),
                    })
                  : gt("Not installed.");
  return (
    <section
      aria-label={gt("Claude setup")}
      className="@container/setup divide-y divide-border/50 text-xs [&_[data-slot=settings-row]]:rounded-none"
    >
      <SettingsRow
        title={gt("Runtime")}
        description={gt("DoeDesk downloads Claude and keeps it up to date.")}
        status={
          !canInstall ? (
            <p className="text-muted-foreground">
              <T>Uses the custom binary path below. Clear it to let DoeDesk download Claude.</T>
            </p>
          ) : undefined
        }
        control={
          <div className="flex w-full min-w-0 flex-col gap-2 @min-[32rem]/settings-row:w-56 @min-[32rem]/settings-row:text-end">
            <p role="status" className="min-h-4 text-muted-foreground tabular-nums">
              {runtimeText}
            </p>
            <div className="h-1">{progress}</div>
            <div className="grid min-h-7 grid-cols-[1.75rem_minmax(0,1fr)] gap-2">
              <div className="col-start-2 row-start-1 grid">
                {step === "installing" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending || !installation?.operationId}
                    onClick={cancel}
                  >
                    <T>Cancel installation</T>
                  </Button>
                ) : canInstall ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={unavailable || busy}
                    onClick={() => void install(beginOperation())}
                  >
                    {updateVersion !== null
                      ? gt("Update Claude")
                      : managedVersion !== null
                        ? gt("Reinstall Claude")
                        : installation?.phase === "failed" || installation?.phase === "cancelled"
                          ? gt("Retry installation")
                          : provider?.installed
                            ? gt("Install managed runtime")
                            : gt("Install Claude")}
                  </Button>
                ) : null}
              </div>
              {installation?.canRemove && step !== "installing" ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="col-start-1 row-start-1"
                      aria-label={gt("Remove downloaded runtime")}
                      disabled={unavailable || busy}
                      onClick={() => void removeRuntime()}
                    />
                  }
                  label={
                    <>
                      <T>Remove downloaded runtime</T>
                    </>
                  }
                >
                  <Trash2Icon className="size-3.5" />
                </SharedTooltipTrigger>
              ) : null}
            </div>
          </div>
        }
      />
      <SettingsRow
        title={gt("Account")}
        description={
          <span role="status">
            {step === "signingIn"
              ? signInText
              : step === "ready"
                ? signedInText
                : !enabled
                  ? gt("Turn on Claude to sign in.")
                  : gt(
                      "Use your Claude subscription, or an Anthropic Console account billed by use.",
                    )}
          </span>
        }
        control={
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            {step === "signingIn" ? (
              <>
                {openSignInButton}
                {cancelButton}
              </>
            ) : step === "ready" ? (
              (provider?.auth.canLogout ?? provider?.setup?.canAuthenticate) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={unavailable || busy}
                  onClick={() => void signOut()}
                >
                  <T>Sign out</T>
                </Button>
              ) : null
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={unavailable || busy || step === "missingProgram"}
                  onClick={() => setup()}
                >
                  {retrying && step === "signIn" ? gt("Retry sign-in") : gt("Sign in with Claude")}
                </Button>
                {consoleMethod ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={unavailable || busy || step === "missingProgram"}
                    onClick={() => setup(consoleMethod.id)}
                  >
                    <T>Anthropic Console</T>
                  </Button>
                ) : null}
              </>
            )}
          </div>
        }
      >
        {signInHelp ? <div className="py-2">{signInHelp}</div> : null}
      </SettingsRow>
      {failure ? (
        <p role="alert" className="px-3 py-2 text-destructive [overflow-wrap:anywhere] sm:px-4">
          {failure}
        </p>
      ) : null}
    </section>
  );
}
