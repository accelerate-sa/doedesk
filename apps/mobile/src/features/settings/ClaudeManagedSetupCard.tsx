import { RegistryContext } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ServerProvider } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useContext, useEffect, useRef, useState } from "react";
import { TextInput, useWindowDimensions, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { Progress } from "../../components/ui/Progress";
import { m } from "../../i18n/messages";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  claudeCodeField,
  claudeSetupStep,
  claudeSignInUrl,
  claudeUpdateVersion,
  settleProviderInstall,
  waitForQuerySettled,
} from "./claude-setup";
import { ProviderAccountSummary } from "./components/ProviderAccountSummary";
import type { SettingsTarget } from "./settings-environment-filter";

const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false } as const;
const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/**
 * Installs Claude on a computer and signs it in from the phone, with no terminal: the computer's
 * server downloads the program, and the sign-in page ends in a code that is pasted here.
 */
export function ClaudeManagedSetupCard({
  environment,
  provider,
  showRuntime,
}: {
  readonly environment: SettingsTarget;
  readonly provider: ServerProvider;
  /** One downloaded Claude serves every account on a computer, so only one card manages it. */
  readonly showRuntime: boolean;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const environmentId = environment.environmentId;
  const instanceId = provider.instanceId;
  const target = { environmentId, input: { instanceId } };
  const authQuery = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
  const installQuery = useEnvironmentQuery(serverEnvironment.providerInstallState(target));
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
  // Matches ListRowLayout: large text stacks the action below instead of squeezing the status.
  const stacked = useWindowDimensions().fontScale >= 1.5;

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [awaitingSignIn, setAwaitingSignIn] = useState(false);
  const [codeDraft, setCodeDraft] = useState({ flowId: "", value: "" });
  const [copiedFlowId, setCopiedFlowId] = useState<string | null>(null);
  // The setup this client started. Signing in once the install lands belongs to it alone, so
  // Cancel, a new attempt, or leaving the page stop it.
  const operation = useRef<AbortController | null>(null);
  const beginOperation = () => {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    return controller.signal;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight setup AbortController on unmount
  useEffect(() => () => operation.current?.abort(), []);

  const authenticated = provider.auth.status === "authenticated";
  if (
    awaitingSignIn &&
    (authenticated || auth?.phase === "failed" || auth?.phase === "cancelled")
  ) {
    setAwaitingSignIn(false);
  }
  // A sign-in can end on another client or with a pasted code, so the provider is checked again
  // from here instead of from the tap that started it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to check Claude again once the sign-in flow succeeds
  useEffect(() => {
    if (awaitingSignIn && auth?.phase === "succeeded") {
      void refreshProviders({ environmentId, input: { instanceId } });
    }
  }, [awaitingSignIn, auth?.phase, refreshProviders, environmentId, instanceId]);

  const step = claudeSetupStep({ provider, installation, auth, awaitingSignIn });
  const url = step === "signingIn" ? claudeSignInUrl(auth) : null;
  const codeField = step === "signingIn" ? claudeCodeField(auth) : null;
  const code = codeDraft.flowId === auth?.flowId ? codeDraft.value : "";
  const updateVersion = claudeUpdateVersion(installation);
  const queryError = authQuery.error ?? installQuery.error;
  const unavailable = !provider.enabled || pending || queryError !== null;
  const busy = pending || step === "installing" || step === "signingIn";
  const consoleMethod = auth?.methods?.find((method) => method.id === "console");
  const canInstall = provider.setup?.canInstall === true;
  const managedVersion = installation?.installedVersion ?? null;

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
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : gt("Claude setup failed. Try again."),
        );
      }
      return false;
    }
    onSuccess?.(result.value);
    return true;
  };

  const signIn = (methodId: string) =>
    run(
      () => startAuth({ environmentId, input: { instanceId, methodId } }),
      () => setAwaitingSignIn(true),
    );

  const install = (signal: AbortSignal, then?: () => void) =>
    run(
      () => startInstall(target),
      (started) => {
        void waitForQuerySettled({
          registry,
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
    if (step === "install") void install(signal, () => void signIn(methodId));
    else void signIn(methodId);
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

  const openSignInPage = () => {
    if (!url) return;
    // The link comes from the computer, so only a web address is handed to the phone's browser.
    if (!/^https?:\/\//i.test(url)) {
      setError(gt("This sign-in link is not a web address, so it was not opened."));
      return;
    }
    void tryOpenExternalUrl(url, "provider-auth").then((opened) => {
      if (!opened) {
        setError(gt("Could not open the sign-in page. Copy the link and open it in your browser."));
      }
    });
  };

  const copyLink = () => {
    if (!url) return;
    const flowId = auth?.flowId ?? null;
    void tryCopyTextWithHaptic(url, { target: "Claude sign-in link" }).then((copied) => {
      if (copied) setCopiedFlowId(flowId);
      else setError(gt("Could not copy the sign-in link."));
    });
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

  const signOut = () =>
    Dialog.confirm({
      title: gt("Sign out?"),
      message: gt(
        "Running chats sharing this sign-in on {environment} will stop. Chat history is kept.",
        { environment: environment.label },
      ),
      confirmText: gt("Sign out"),
      destructive: true,
      onConfirm: () => void run(() => logoutAuth(target)),
    });

  const removeRuntime = () =>
    Dialog.confirm({
      title: gt("Remove downloaded Claude?"),
      message: gt(
        "This removes the copy of Claude that DoeDesk downloaded to {environment}. Your sign-in and chat history are kept.",
        { environment: environment.label },
      ),
      confirmText: gt("Remove"),
      destructive: true,
      onConfirm: () => void run(() => removeInstall(target)),
    });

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
    step === "installing" ? (
      <Progress
        label={gt("Claude download")}
        value={
          installation?.phase === "downloading" &&
          installation.totalBytes !== null &&
          installation.totalBytes > 0
            ? installation.downloadedBytes / installation.totalBytes
            : undefined
        }
      />
    ) : null;
  const runtimeText =
    installation === null
      ? gt("Checking Claude.")
      : step === "installing"
        ? installText
        : updateVersion !== null
          ? gt("Update available: v{version}.", { version: updateVersion })
          : managedVersion !== null
            ? gt("Installed · v{version}.", { version: managedVersion })
            : provider.installed
              ? gt("Installed.")
              : !canInstall
                ? gt("Claude was not found at the program path set for it in Settings.")
                : installation.totalBytes
                  ? gt("{size} MB download.", {
                      size: Math.ceil(installation.totalBytes / 1_000_000),
                    })
                  : gt("Not installed.");
  const accountText =
    step === "installing"
      ? showRuntime
        ? gt("You sign in here once Claude is installed.")
        : installText
      : step === "signingIn"
        ? url
          ? codeField !== null
            ? gt("Open the sign-in page, then paste the code it shows here.")
            : gt("Finish signing in in your browser.")
          : auth?.phase === "starting" || auth === null
            ? gt("Starting sign-in…")
            : gt("Finishing sign-in...")
        : step === "ready"
          ? gt("Signed in")
          : !provider.enabled
            ? gt("Turned off")
            : step === "missingProgram"
              ? gt("Claude was not found at the program path set for it in Settings.")
              : step === "install"
                ? installation?.totalBytes
                  ? gt(
                      "DoeDesk downloads Claude to {environment} ({size} MB). Then you sign in here.",
                      {
                        environment: environment.label,
                        size: Math.ceil(installation.totalBytes / 1_000_000),
                      },
                    )
                  : gt("DoeDesk downloads Claude to {environment}. Then you sign in here.", {
                      environment: environment.label,
                    })
                : gt(
                    "Use your Claude subscription, or an Anthropic Console account billed by use.",
                  );
  const email = step === "ready" && provider.enabled ? provider.auth.email?.trim() : undefined;
  const failure =
    error ??
    queryError ??
    (step !== "installing" && installation?.phase === "failed" ? installation.message : null) ??
    (step !== "signingIn" && auth?.phase === "failed" ? auth.message : null);
  const retrying =
    step === "install"
      ? installation?.phase === "failed" || installation?.phase === "cancelled"
      : auth?.phase === "failed" || auth?.phase === "cancelled";
  const canSignOut = provider.auth.canLogout ?? provider.setup?.canAuthenticate ?? false;
  const cancelDisabled =
    pending || (step === "installing" ? !installation?.operationId : !auth?.flowId);
  const rowClassName = stacked ? "items-start gap-3" : "flex-row items-center gap-3";

  return (
    <View>
      {showRuntime ? (
        <View className="gap-2 border-t border-border-subtle px-4 py-3">
          <View className={rowClassName}>
            <ProviderAccountSummary
              name={gt("Runtime", { $context: "the Claude program DoeDesk downloads" })}
              status={runtimeText}
              email={undefined}
            />
            {installation?.canRemove && step !== "installing" ? (
              <ControlPill
                icon="trash"
                accessibilityLabel={gt("Remove downloaded runtime")}
                disabled={unavailable || busy}
                onPress={removeRuntime}
              />
            ) : null}
            {step === "installing" ? (
              <ControlPill
                variant="pill"
                label={gt("Cancel installation")}
                disabled={cancelDisabled}
                onPress={cancel}
              />
            ) : canInstall ? (
              <ControlPill
                variant="pill"
                label={
                  updateVersion !== null
                    ? gt("Update Claude")
                    : managedVersion !== null
                      ? gt("Reinstall Claude")
                      : installation?.phase === "failed" || installation?.phase === "cancelled"
                        ? gt("Retry installation")
                        : provider.installed
                          ? gt("Install managed runtime")
                          : gt("Install Claude")
                }
                disabled={unavailable || busy}
                onPress={() => void install(beginOperation())}
              />
            ) : null}
          </View>
          {progress}
        </View>
      ) : null}
      <View className="gap-3 border-t border-border-subtle px-4 py-3">
        <View className={rowClassName}>
          <ProviderAccountSummary
            key={email}
            name={gt("Account", { $context: "the account an AI tool is signed in with" })}
            status={accountText}
            email={email}
          />
          {pending ? (
            <View className="h-11 w-11 items-center justify-center">
              <AppActivityIndicator colorClassName="accent-icon" />
            </View>
          ) : step === "ready" && canSignOut ? (
            <ControlPill
              variant="pill"
              label={gt("Sign out")}
              disabled={unavailable || busy}
              onPress={signOut}
            />
          ) : null}
        </View>
        {step === "installing" && !showRuntime ? progress : null}
        {step === "signingIn" || (step === "installing" && !showRuntime) ? (
          <View className="gap-2">
            {codeField !== null ? (
              <View className="flex-row items-center gap-2">
                <TextInput
                  accessibilityLabel={gt("Code from the sign-in page")}
                  className="min-w-0 flex-1 rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
                  placeholderTextColorClassName="accent-foreground-muted"
                  placeholder={gt("Paste the code")}
                  // The code is Latin text; left to right keeps it readable in an Arabic layout.
                  style={{ writingDirection: "ltr", textAlign: "left" }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  editable={!pending}
                  maxLength={16_384}
                  returnKeyType="done"
                  value={code}
                  onChangeText={(value) => setCodeDraft({ flowId: auth?.flowId ?? "", value })}
                  onSubmitEditing={submitCode}
                />
                <ControlPill
                  variant={code.trim() ? "primary" : "pill"}
                  label={gt("Continue")}
                  disabled={pending || !code.trim()}
                  onPress={submitCode}
                />
              </View>
            ) : null}
            <View className="flex-row flex-wrap items-center gap-2">
              {url ? (
                <>
                  <ControlPill
                    variant={code.trim() ? "pill" : "primary"}
                    label={gt("Open sign-in page")}
                    onPress={openSignInPage}
                  />
                  <ControlPill
                    variant="pill"
                    label={
                      copiedFlowId !== null && copiedFlowId === auth?.flowId
                        ? gt("Link copied")
                        : gt("Copy link")
                    }
                    onPress={copyLink}
                  />
                </>
              ) : null}
              <ControlPill
                variant="pill"
                label={gt("Cancel")}
                disabled={cancelDisabled}
                onPress={cancel}
              />
            </View>
          </View>
        ) : step === "install" || step === "signIn" ? (
          <View className="flex-row flex-wrap items-center gap-2">
            <ControlPill
              variant="primary"
              label={
                retrying
                  ? gt("Try again")
                  : step === "install"
                    ? gt("Set up Claude")
                    : gt("Sign in with Claude")
              }
              disabled={unavailable || busy}
              onPress={() => setup()}
            />
            {consoleMethod ? (
              <ControlPill
                variant="pill"
                label={gt("Use an API account")}
                disabled={unavailable || busy}
                onPress={() => setup(consoleMethod.id)}
              />
            ) : null}
          </View>
        ) : null}
        {failure ? (
          <Text accessibilityRole="alert" selectable className="text-danger-foreground">
            {failure}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
