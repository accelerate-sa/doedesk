import { useAtomValue } from "@effect/atom-react";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadRunPrivacy } from "@t3tools/client-runtime/state/thread-privacy";
import {
  type ChatPrivacyMode,
  AuthSettingsWriteScope,
  type DeidentifyRulesRequest,
  DeidentifyRulesResult,
  type EnvironmentId,
  type PrivacyAccountRequest,
  type PrivacyClearAnswer,
  type PrivacyConfigureRequest,
  type PrivacyPreferenceRequest,
  type PrivacyProfileRequest,
  type PrivacySealedListing,
  type PrivacySealedProvenanceSpan,
  type PrivacySealedRequest,
  type PrivacySealedTurn,
  type PrivacySignInRequest,
  type PrivacyStatus,
  type PrivacyTurnValuesRequest,
  type PrivacyVault,
  type PrivacyVaultRequest,
  type ScopedThreadRef,
  type UsageDataRequest,
  type UsageDataStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import {
  deidentifyRulesUrl,
  latestOf,
  type Newer,
  type SignInOptions,
  signInOptionsOf,
} from "./privacy-model";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";
import { environmentThreadDetails } from "./threads";
import { useAtomCommand } from "./use-atom-command";

/**
 * Privacy as the phone asks a computer for it. The phone holds no vault, no account and no
 * sealed file: every answer here is the connected computer's, read and changed over that
 * computer's own HTTP API with this device's sign-in to it.
 */

// A status or a list is a quick read; a sign-in, an export or a seal waits on DoeDesk Cloud.
const READ_TIMEOUT_MS = 15_000;
const CHANGE_TIMEOUT_MS = 90_000;

const RULES_UNAVAILABLE: DeidentifyRulesResult = { ok: false, reason: "unavailable" };
// Told apart from other refusals by identity, so a refused sign-in is renewed once and retried.
const RULES_UNAUTHORIZED: DeidentifyRulesResult = { ok: false, reason: "unavailable" };
const decodeRulesResult = Schema.decodeUnknownEffect(DeidentifyRulesResult);

const newerFamily = <A>(label: string) =>
  Atom.family((key: string) =>
    Atom.make<Newer<A> | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`${label}:${key}`)),
  );

const newerStatus = newerFamily<PrivacyStatus>("mobile:privacy:newer-status");
// Real values: held only while a screen that shows them reads this, never kept alive.
const newerVault = Atom.family((environmentId: string) =>
  Atom.make<Newer<PrivacyVault> | null>(null).pipe(
    Atom.withLabel(`mobile:privacy:newer-vault:${environmentId}`),
  ),
);
const newerUsageData = newerFamily<UsageDataStatus>("mobile:privacy:newer-usage-data");
const newerSealed = newerFamily<PrivacySealedListing>("mobile:privacy:newer-sealed");

const sealedKey = (environmentId: EnvironmentId, projectId: string): string =>
  JSON.stringify([environmentId, projectId]);

const statusQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:status",
  staleTimeMs: 20_000,
  execute: (_input: null) =>
    executeConnectedEnvironmentHttpRequest({
      group: "privacy",
      method: "GET",
      url: (urls) => urls.status(),
      timeoutMs: READ_TIMEOUT_MS,
      request: ({ client, headers }) => client.status({ headers }),
    }),
});

const usageDataQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:usage-data",
  staleTimeMs: 20_000,
  execute: (_input: null) =>
    executeConnectedEnvironmentHttpRequest({
      group: "privacy",
      method: "GET",
      url: (urls) => urls.usageData(),
      timeoutMs: READ_TIMEOUT_MS,
      request: ({ client, headers }) => client.usageData({ headers }),
    }),
});

// The real values: read only while a screen that shows them is open, and not kept after it.
const vaultQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:vault",
  idleTtlMs: 0,
  execute: (_input: null) =>
    executeConnectedEnvironmentHttpRequest({
      group: "privacy",
      method: "GET",
      url: (urls) => urls.vault(),
      timeoutMs: READ_TIMEOUT_MS,
      request: ({ client, headers }) => client.vault({ headers }),
    }),
});

const sealedRequest = (payload: PrivacySealedRequest, timeoutMs: number) =>
  executeConnectedEnvironmentHttpRequest({
    group: "privacy",
    method: "POST",
    url: (urls) => urls.sealed(),
    timeoutMs,
    request: ({ client, headers }) => client.sealed({ headers, payload }),
  });

const sealedListingQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:sealed",
  staleTimeMs: 20_000,
  execute: (input: { readonly projectId: string }) =>
    sealedRequest({ action: "list", projectId: input.projectId }, READ_TIMEOUT_MS).pipe(
      Effect.map((result) => result.listing),
    ),
});

const sealedAnswersQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:sealed-answers",
  idleTtlMs: 0,
  execute: (input: { readonly projectId: string }) =>
    sealedRequest({ action: "answers", projectId: input.projectId }, READ_TIMEOUT_MS).pipe(
      Effect.map((result): ReadonlyArray<PrivacyClearAnswer> => result.answers ?? []),
    ),
});

/** A finished file with its sealed values in place, and where each value came from. */
export interface SealedOutput {
  readonly text: string;
  readonly provenance: ReadonlyArray<PrivacySealedProvenanceSpan>;
  /** Its draft is kept, so an agent can revise it. */
  readonly hasTemplate: boolean;
}

// The file's real text: read while its viewer is open, and not kept after it.
const sealedOutputQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:sealed-output",
  idleTtlMs: 0,
  execute: (input: { readonly projectId: string; readonly name: string }) =>
    sealedRequest(
      { action: "output", projectId: input.projectId, name: input.name },
      READ_TIMEOUT_MS,
    ).pipe(
      Effect.map((result): { readonly output: SealedOutput | null } => ({
        output:
          result.output === null
            ? null
            : {
                text: result.output,
                provenance: result.provenance ?? [],
                hasTemplate: result.hasTemplate !== false,
              },
      })),
    ),
});

const sealedTurnQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:sealed-turn",
  idleTtlMs: 0,
  execute: (input: { readonly projectId: string; readonly runId: string }) =>
    sealedRequest(
      { action: "turn", projectId: input.projectId, runId: input.runId },
      READ_TIMEOUT_MS,
    ).pipe(
      Effect.map((result): { readonly turn: PrivacySealedTurn | null } => ({
        turn: result.turn ?? null,
      })),
    ),
});

/** What DoeDesk Cloud says before anyone signs in, with the documents in force. */
const signInOptionsQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:privacy:sign-in-options",
  idleTtlMs: 0,
  execute: (_input: null) =>
    executeConnectedEnvironmentHttpRequest({
      group: "privacy",
      method: "POST",
      url: (urls) => urls.signIn(),
      timeoutMs: CHANGE_TIMEOUT_MS,
      request: ({ client, headers }) => client.signIn({ headers, payload: { step: "options" } }),
    }),
});

const readNow = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
): A | null => AsyncResult.getOrElse(registry.get(atom), () => null);

const keepStatus = (
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  status: PrivacyStatus,
): Effect.Effect<void> =>
  Effect.sync(() =>
    registry.set(newerStatus(environmentId), {
      value: status,
      over: readNow(registry, statusQuery({ environmentId, input: null })),
    }),
  );

/** Requests that change nothing, so the folder's list is not replaced after them. */
const READS_OF_SEALED: ReadonlySet<PrivacySealedRequest["action"]> = new Set([
  "inspect",
  "inspectPaths",
  "inspectFolder",
  "inspectCopy",
  "labels",
  "output",
  "answers",
  "turn",
]);

export const privacyEnvironment = {
  status: statusQuery,
  usageData: usageDataQuery,
  vault: vaultQuery,
  sealedListing: sealedListingQuery,
  sealedAnswers: sealedAnswersQuery,
  configure: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:configure",
    execute: (payload: PrivacyConfigureRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.configure(),
        timeoutMs: CHANGE_TIMEOUT_MS,
        request: ({ client, headers }) => client.configure({ headers, payload }),
      }).pipe(Effect.tap((result) => keepStatus(registry, environmentId, result.status))),
  }),
  signIn: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:sign-in",
    execute: (payload: PrivacySignInRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.signIn(),
        timeoutMs: CHANGE_TIMEOUT_MS,
        request: ({ client, headers }) => client.signIn({ headers, payload }),
      }).pipe(Effect.tap((result) => keepStatus(registry, environmentId, result.status))),
  }),
  saveProfile: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:profile",
    execute: (payload: PrivacyProfileRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.profile(),
        timeoutMs: CHANGE_TIMEOUT_MS,
        request: ({ client, headers }) => client.profile({ headers, payload }),
      }).pipe(Effect.tap((status) => keepStatus(registry, environmentId, status))),
  }),
  setPreference: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:preference",
    execute: (payload: PrivacyPreferenceRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.preference(),
        timeoutMs: READ_TIMEOUT_MS,
        request: ({ client, headers }) => client.preference({ headers, payload }),
      }).pipe(Effect.tap((status) => keepStatus(registry, environmentId, status))),
  }),
  account: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:account",
    execute: (payload: PrivacyAccountRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.account(),
        timeoutMs: CHANGE_TIMEOUT_MS,
        request: ({ client, headers }) => client.account({ headers, payload }),
      }).pipe(Effect.tap((result) => keepStatus(registry, environmentId, result.status))),
  }),
  setUsageData: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:set-usage-data",
    execute: (payload: UsageDataRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.setUsageData(),
        timeoutMs: READ_TIMEOUT_MS,
        request: ({ client, headers }) => client.setUsageData({ headers, payload }),
      }).pipe(
        Effect.tap((status) =>
          Effect.sync(() =>
            registry.set(newerUsageData(environmentId), {
              value: status,
              over: readNow(registry, usageDataQuery({ environmentId, input: null })),
            }),
          ),
        ),
      ),
  }),
  changeVault: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:change-vault",
    execute: (payload: PrivacyVaultRequest, registry, environmentId) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.changeVault(),
        timeoutMs: READ_TIMEOUT_MS,
        request: ({ client, headers }) => client.changeVault({ headers, payload }),
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() =>
            registry.set(newerVault(environmentId), {
              value: result.vault,
              over: readNow(registry, vaultQuery({ environmentId, input: null })),
            }),
          ),
        ),
        Effect.tap((result) => keepStatus(registry, environmentId, result.status)),
      ),
  }),
  sealed: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:sealed-change",
    execute: (payload: PrivacySealedRequest, registry, environmentId) =>
      sealedRequest(payload, CHANGE_TIMEOUT_MS).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (READS_OF_SEALED.has(payload.action)) return;
            registry.set(newerSealed(sealedKey(environmentId, payload.projectId)), {
              value: result.listing,
              over: readNow(
                registry,
                sealedListingQuery({ environmentId, input: { projectId: payload.projectId } }),
              ),
            });
            // The status counts the computer's sealed files, which the chat's mode control reads.
            registry.refresh(statusQuery({ environmentId, input: null }));
          }),
        ),
      ),
  }),
  turnValues: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:turn-values",
    execute: (payload: PrivacyTurnValuesRequest) =>
      executeConnectedEnvironmentHttpRequest({
        group: "privacy",
        method: "POST",
        url: (urls) => urls.turnValues(),
        timeoutMs: READ_TIMEOUT_MS,
        request: ({ client, headers }) => client.turnValues({ headers, payload }),
      }),
  }),
  /** A folder's never-hide list. Its route answers with a file elsewhere, so it is not typed. */
  rules: createEnvironmentCommand(connectionAtomRuntime, {
    label: "mobile:privacy:rules",
    execute: (payload: DeidentifyRulesRequest) => {
      let requestUrl = "";
      return executeConnectedEnvironmentHttpRequest<
        "privacy",
        DeidentifyRulesResult,
        unknown,
        HttpClient.HttpClient
      >({
        group: "privacy",
        method: "POST",
        url: (urls) => {
          requestUrl = deidentifyRulesUrl(urls.status());
          return requestUrl;
        },
        timeoutMs: READ_TIMEOUT_MS,
        isUnauthorizedResponse: (result) => result === RULES_UNAUTHORIZED,
        request: ({ headers }) =>
          HttpClient.HttpClient.pipe(
            Effect.flatMap((http) =>
              http.execute(
                HttpClientRequest.post(requestUrl).pipe(
                  HttpClientRequest.setHeaders({ ...headers }),
                  HttpClientRequest.bodyJsonUnsafe(payload),
                ),
              ),
            ),
            Effect.flatMap((response) =>
              response.status === 401
                ? Effect.succeed(RULES_UNAUTHORIZED)
                : response.status < 200 || response.status >= 300
                  ? Effect.succeed(RULES_UNAVAILABLE)
                  : response.json.pipe(
                      Effect.flatMap((body) => decodeRulesResult(body)),
                      Effect.map((result): DeidentifyRulesResult => result),
                    ),
            ),
          ),
      });
    },
  }),
};

/** Asked while a sign-in form is on screen. Null while DoeDesk Cloud has not answered. */
export function useSignInOptions(environmentId: EnvironmentId | null): {
  readonly options: SignInOptions | null;
  readonly refresh: () => void;
} {
  const query = useEnvironmentQuery(
    environmentId === null ? null : signInOptionsQuery({ environmentId, input: null }),
  );
  return {
    options:
      query.data !== null
        ? signInOptionsOf(query.data)
        : query.error !== null
          ? signInOptionsOf(null)
          : null,
    refresh: query.refresh,
  };
}

export interface PrivacyStatusView {
  /** Null while the computer has not answered, and when it could not be asked. */
  readonly status: PrivacyStatus | null;
  readonly loading: boolean;
  /** Why the computer could not be asked, in the app's language. */
  readonly error: string | null;
  readonly refresh: () => void;
}

/** A computer's privacy status. With no computer, nothing is asked. */
export function usePrivacyStatus(environmentId: EnvironmentId | null): PrivacyStatusView {
  const query = useEnvironmentQuery(
    environmentId === null ? null : statusQuery({ environmentId, input: null }),
  );
  const newer = useAtomValue(newerStatus(environmentId ?? ""));
  const status = latestOf(query.data, environmentId === null ? null : newer);
  return {
    status,
    loading: status === null && query.isPending,
    error: status === null ? query.error : null,
    refresh: query.refresh,
  };
}

/** Where usage data stands on a computer. Null while loading, and when it could not be asked. */
export function useUsageDataStatus(environmentId: EnvironmentId | null): UsageDataStatus | null {
  const query = useEnvironmentQuery(
    environmentId === null ? null : usageDataQuery({ environmentId, input: null }),
  );
  const newer = useAtomValue(newerUsageData(environmentId ?? ""));
  return latestOf(query.data, environmentId === null ? null : newer);
}

const NO_VAULT = Atom.make<Newer<PrivacyVault> | null>(null).pipe(
  Atom.withLabel("mobile:privacy:no-vault"),
);

/**
 * The computer's stand-ins beside their real values. Asked only while `shown`: once the list is
 * closed nothing reads the values, and the phone lets go of them.
 */
export function usePrivacyVault(
  environmentId: EnvironmentId | null,
  shown: boolean,
): { readonly vault: PrivacyVault | null; readonly loading: boolean; readonly failed: boolean } {
  const asked = shown && environmentId !== null;
  const query = useEnvironmentQuery(asked ? vaultQuery({ environmentId, input: null }) : null);
  const newer = useAtomValue(asked ? newerVault(environmentId) : NO_VAULT);
  const vault = asked ? latestOf(query.data, newer) : null;
  return {
    vault,
    loading: asked && vault === null && query.isPending,
    failed: asked && vault === null && query.error !== null,
  };
}

/** A folder's sealed files and folders. Null while loading, with no folder, and when refused. */
export function useSealedListing(
  environmentId: EnvironmentId | null,
  projectId: string | null,
): PrivacySealedListing | null {
  const asked = environmentId !== null && projectId !== null;
  const query = useEnvironmentQuery(
    asked ? sealedListingQuery({ environmentId, input: { projectId } }) : null,
  );
  const newer = useAtomValue(newerSealed(asked ? sealedKey(environmentId, projectId) : ""));
  return asked ? latestOf(query.data, newer) : null;
}

/**
 * A folder's sealed files for a screen that only marks them, such as the file browser. Asked only
 * of a computer that holds sealed files, by a device trusted with that computer's settings, so a
 * screen that shows it never waits on it and never asks a computer that would refuse.
 */
export function useSealedListingWhereHeld(
  environmentId: EnvironmentId | null,
  projectId: string | null,
): PrivacySealedListing | null {
  const { status } = usePrivacyStatus(projectId === null ? null : environmentId);
  const trusted = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const held = status !== null && (status.sealedDocuments ?? 0) + (status.sealedFolders ?? 0) > 0;
  return useSealedListing(trusted && held ? environmentId : null, projectId);
}

/** Every answer about a folder's sealed files that reached the AI as it is. Asked while `shown`. */
export function useSealedAnswers(
  environmentId: EnvironmentId | null,
  projectId: string | null,
  shown: boolean,
): ReadonlyArray<PrivacyClearAnswer> | null {
  const asked = shown && environmentId !== null && projectId !== null;
  const query = useEnvironmentQuery(
    asked ? sealedAnswersQuery({ environmentId, input: { projectId } }) : null,
  );
  return asked ? query.data : null;
}

/**
 * The mode the person chose for a chat that has not been sent yet, by its draft. Null: it
 * starts in the mode they used last. Kept while the draft is on screen.
 */
export const draftChatModeAtom = Atom.family((draftKey: string) =>
  Atom.make<ChatPrivacyMode | null>(null).pipe(
    Atom.withLabel(`mobile:privacy:draft-chat-mode:${draftKey}`),
  ),
);

const NO_RUN_PRIVACY = Atom.make<ReadonlyArray<ThreadRunPrivacy>>([]).pipe(
  Atom.withLabel("mobile:privacy:no-run-privacy"),
);

/** What was done for the privacy of each turn of a chat, as its computer recorded it. */
export function useThreadRunPrivacy(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<ThreadRunPrivacy> {
  return useAtomValue(
    threadRef === null ? NO_RUN_PRIVACY : environmentThreadDetails.runPrivacyAtom(threadRef),
  );
}

export type SealedOutputState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  /** The computer no longer stores the file. */
  | { readonly kind: "gone" }
  | { readonly kind: "shown"; readonly output: SealedOutput };

/** A finished file's text, read from the computer that holds it while its viewer is open. */
export function useSealedOutput(
  environmentId: EnvironmentId,
  projectId: string,
  name: string,
): SealedOutputState {
  const query = useEnvironmentQuery(
    sealedOutputQuery({ environmentId, input: { projectId, name } }),
  );
  if (query.data !== null) {
    return query.data.output === null
      ? { kind: "gone" }
      : { kind: "shown", output: query.data.output };
  }
  return query.error === null ? { kind: "loading" } : { kind: "failed" };
}

export type SealedTurnState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  /** `turn` is null when the turn asked nothing, or its record is no longer kept. */
  | { readonly kind: "shown"; readonly turn: PrivacySealedTurn | null };

/** What one turn asked of sealed files, read from the computer that holds them. */
export function useSealedTurn(
  environmentId: EnvironmentId | null,
  projectId: string | null,
  runId: string | null,
): SealedTurnState {
  const asked = environmentId !== null && projectId !== null && runId !== null;
  const query = useEnvironmentQuery(
    asked ? sealedTurnQuery({ environmentId, input: { projectId, runId } }) : null,
  );
  if (query.data !== null) return { kind: "shown", turn: query.data.turn };
  return asked && query.error !== null ? { kind: "failed" } : { kind: "loading" };
}

type Target<Command> = Command extends (
  value: { readonly environmentId: EnvironmentId; readonly input: infer Input },
  ...rest: ReadonlyArray<never>
) => Promise<AsyncResult.AsyncResult<infer A, unknown>>
  ? (input: Input) => Promise<A | null>
  : never;

/**
 * What the phone asks a computer to do about privacy. Each answers with the computer's result,
 * or null when the computer could not be reached or refused this device: the screen that asked
 * says so, in the person's language.
 */
export function usePrivacyActions(environmentId: EnvironmentId | null) {
  const quiet = { reportFailure: false } as const;
  const configure = useAtomCommand(privacyEnvironment.configure, quiet);
  const signIn = useAtomCommand(privacyEnvironment.signIn, quiet);
  const saveProfile = useAtomCommand(privacyEnvironment.saveProfile, quiet);
  const setPreference = useAtomCommand(privacyEnvironment.setPreference, quiet);
  const account = useAtomCommand(privacyEnvironment.account, quiet);
  const setUsageData = useAtomCommand(privacyEnvironment.setUsageData, quiet);
  const changeVault = useAtomCommand(privacyEnvironment.changeVault, quiet);
  const sealed = useAtomCommand(privacyEnvironment.sealed, quiet);
  const turnValues = useAtomCommand(privacyEnvironment.turnValues, quiet);
  const rules = useAtomCommand(privacyEnvironment.rules, quiet);

  const ask =
    <Input, A>(
      command: (value: {
        readonly environmentId: EnvironmentId;
        readonly input: Input;
      }) => Promise<AsyncResult.AsyncResult<A, unknown>>,
    ) =>
    async (input: Input): Promise<A | null> => {
      if (environmentId === null) return null;
      const result = await command({ environmentId, input });
      return result._tag === "Success" ? result.value : null;
    };

  return {
    configure: ask(configure) satisfies Target<typeof configure>,
    signIn: ask(signIn) satisfies Target<typeof signIn>,
    saveProfile: ask(saveProfile) satisfies Target<typeof saveProfile>,
    setPreference: ask(setPreference) satisfies Target<typeof setPreference>,
    account: ask(account) satisfies Target<typeof account>,
    setUsageData: ask(setUsageData) satisfies Target<typeof setUsageData>,
    changeVault: ask(changeVault) satisfies Target<typeof changeVault>,
    sealed: ask(sealed) satisfies Target<typeof sealed>,
    turnValues: ask(turnValues) satisfies Target<typeof turnValues>,
    rules: ask(rules) satisfies Target<typeof rules>,
  };
}

export type PrivacyActions = ReturnType<typeof usePrivacyActions>;
export type { SignInOptions } from "./privacy-model";
