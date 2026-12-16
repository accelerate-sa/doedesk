import {
  type AskAnswer,
  makeMaskingCore,
  maskForCopy,
  MaskingRefusedError,
  type PrivacyAccountInput,
  type PrivacyAccountResult,
  type PrivacyAskInput,
  type PrivacyConfigureInput,
  type PrivacyConfigureOutcome,
  type PrivacyController,
  type PrivacyEvaluationOptions,
  type PrivacyPreferenceInput,
  type PrivacyProfileInput,
  type PrivacyProviderInput,
  type PrivacyReadMaskedResult,
  type PrivacySealedListing,
  type PrivacySignInInput,
  type PrivacySignInResult,
  type PrivacyTurnValue,
  type PrivacyWorkerInput,
  type SealedFolderGate,
  type SealedTurnActivity,
  type SealLabelChoice,
  type SealFileResult,
  type SealFolderResult,
  standInsByKind,
  startPrivacyController,
  type TurnTally,
  type UnsealFileResult,
  type UnsealFolderResult,
} from "@t3tools/privacy-gateway";
import {
  type ChatPrivacyMode,
  MAX_TURN_SEALED_HANDLES,
  type PrivacyProviderHealth,
  type PrivacyProviders,
  type PrivacyTurnRecord,
} from "@t3tools/contracts";
import {
  providerConfinement,
  type ProviderConfinementReason,
} from "@t3tools/provider-core/server/confinement";
import {
  setProviderEnvironmentOverlay,
  setSealedFolderLookup,
} from "@t3tools/provider-core/server/instanceEnvironment";
import type { AppTextMasking } from "@t3tools/provider-core/server/textGeneration";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import packageJson from "../../package.json" with { type: "json" };
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "../provider/ProviderInstanceRegistryMutator.ts";
import {
  agentWorkspaceRoots,
  sealChanged,
  setSealedFilesSource,
  setSealedFolderChecks,
  setSealedFolderPaths,
  setSealedProjectCheck,
} from "./agentWorkspaces.ts";

/**
 * How a chat of a provider is carried: in a de-identified copy its program is confined to; in
 * the person's own folder as written (masking off, for everything or for this provider); or not
 * at all, because the program cannot be kept in a copy here (`reason` is the seam's own).
 */
export type ChatMasking =
  | { readonly kind: "copy" }
  | { readonly kind: "off" }
  | { readonly kind: "unconfinable"; readonly reason: ProviderConfinementReason };

/**
 * Privacy for this server: detection, the vault, sealed files, and what the app masks before it
 * hands anything to an AI tool. It changes nothing on the network. (The name is from when a
 * gateway stood in the tools' path.)
 */
export class PrivacyGateway extends Context.Service<
  PrivacyGateway,
  {
    readonly status: Effect.Effect<ReturnType<PrivacyController["status"]>>;
    readonly configure: (input: PrivacyConfigureInput) => Effect.Effect<PrivacyConfigureOutcome>;
    readonly signIn: (input: PrivacySignInInput) => Effect.Effect<PrivacySignInResult>;
    /** Accepting the Terms, a copy of the account's data, and deleting the account. */
    readonly account: (input: PrivacyAccountInput) => Effect.Effect<PrivacyAccountResult>;
    readonly saveProfile: (input: PrivacyProfileInput) => Effect.Effect<void>;
    readonly setPreference: (input: PrivacyPreferenceInput) => Effect.Effect<void>;
    /**
     * Emits when some provider's processes need a restart to be started as the settings now
     * say: the function tells, by driver kind, which providers those are.
     */
    readonly routingChanges: Stream.Stream<(provider: string) => boolean>;
    /** A short-lived signed token proving the signed-in account to another DoeDesk service. */
    readonly accountToken: (audience: string) => Effect.Effect<string | null>;
    /** What was done for a turn that just ended, to keep on the turn. Undefined: nothing to say. */
    readonly recordTurn: (input: TurnInput) => Effect.Effect<PrivacyTurnRecord | undefined>;
    /** How a chat of this provider, and of this instance of it, is carried now. */
    readonly maskingFor: (driver: string, instanceId?: string) => Effect.Effect<ChatMasking>;
    /**
     * How the app masks text it hands an AI tool itself for a chat in this mode, such as the
     * text a title is written from. Undefined when it goes as written: the chat is unmasked,
     * or masking is off.
     */
    readonly textMasking: (mode: ChatPrivacyMode) => Effect.Effect<AppTextMasking | undefined>;
    /** Counts what the app did for a chat that runs in a copy, under the chat's own name. */
    readonly noteCopyTurn: (
      threadId: string,
      part: Parameters<PrivacyController["noteCopyTurn"]>[1],
    ) => Effect.Effect<void>;
    /** A turn's stand-ins beside their real values, for the person at this computer. */
    readonly turnValues: (
      runId: string,
    ) => Effect.Effect<ReadonlyArray<PrivacyTurnValue> | undefined>;
    /** Stand-ins and their spellings, for marking replaced values where the person reads them. */
    readonly knownValues: (
      runIds?: ReadonlyArray<string>,
    ) => Effect.Effect<ReturnType<PrivacyController["knownValues"]>>;
    /** The text of an image or PDF, masked: what the agent's reading tool returns. */
    readonly readMasked: (
      bytes: Buffer,
      mediaType: string,
    ) => Effect.Effect<PrivacyReadMaskedResult>;
    /**
     * How the browser tools answer a chat of this provider in this mode. Undefined when they
     * answer as written.
     */
    readonly browserFor: (
      provider: string | undefined,
      chatMode: ChatPrivacyMode | undefined,
    ) => Effect.Effect<ReturnType<PrivacyController["browserFor"]>>;
    /** What de-identifying a file works with. Undefined when the gateway could not start. */
    readonly deidentifyContext: Effect.Effect<ReturnType<PrivacyController["deidentifyContext"]>>;
    /** What was sent in place of recent images and documents, newest first. */
    readonly redactions: Effect.Effect<ReturnType<PrivacyController["redactions"]>>;
    readonly redactionFile: (
      id: string,
      part: "image" | "text",
    ) => Effect.Effect<ReturnType<PrivacyController["redactionFile"]>>;
    readonly clearRedactions: Effect.Effect<void>;
    readonly vault: Effect.Effect<ReturnType<PrivacyController["vault"]>>;
    /** The values the person stopped masking, each with the stand-in it had. */
    readonly unmaskedValues: Effect.Effect<ReturnType<PrivacyController["unmaskedValues"]>>;
    /** Stops masking one value, or masks it again. False when there is no such entry. */
    readonly setValueMasked: (token: string, masked: boolean) => Effect.Effect<boolean>;
    /** Stops masking words by their spelling, where they may be sent as written. */
    readonly stopMaskingValue: (
      value: string,
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["stopMaskingValue"]>>>;
    readonly maskValueAgain: (value: string) => Effect.Effect<boolean>;
    /** Takes a value off the person's list of what is hidden wherever it stands. */
    readonly unpinValue: (token: string) => Effect.Effect<boolean>;
    /**
     * The service chosen for reading, for detection and for the worker, with the providers each
     * can be. A secret is only said to be set or not.
     */
    readonly providers: Effect.Effect<PrivacyProviders>;
    /** Chooses one service's provider and leaves the other two as they are. */
    readonly configureProvider: (input: PrivacyProviderInput) => Effect.Effect<{
      readonly ok: boolean;
      readonly message: string | null;
      readonly health?: PrivacyProviderHealth;
    }>;
    /** Asks a choice's service one small thing, without storing the choice. */
    readonly testProvider: (input: PrivacyProviderInput) => Effect.Effect<PrivacyProviderHealth>;
    /** Connects, changes or removes the worker that reads sealed documents. */
    readonly configureWorker: (
      input: PrivacyWorkerInput,
    ) => Effect.Effect<{ readonly ok: boolean; readonly message: string | null }>;
    /** A file's text, unmasked, for the worker. */
    readonly documentText: (
      name: string,
      bytes: Buffer,
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["documentText"]>>>;
    /**
     * Seals a file for a project: keeps its text where agents cannot read it. `label` is the
     * person's choice of what a provider is told the file is called.
     */
    readonly sealDocument: (
      project: string,
      name: string,
      bytes: Buffer,
      label?: SealLabelChoice,
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["sealDocument"]>>>;
    /** What a project's folder holds of a file that came as a copy. See the controller. */
    readonly attachedFileInFolder: (
      root: string,
      name: string,
      sha256: string,
      size: number,
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["attachedFileInFolder"]>>>;
    /** Seals a file that came as a copy: the file itself where the folder holds it, else the copy. */
    readonly sealAttached: (
      project: string,
      root: string | null,
      name: string,
      bytes: Buffer,
      label?: SealLabelChoice,
      madeFrom?: Parameters<PrivacyController["sealAttached"]>[5],
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["sealAttached"]>>>;
    /** Seals the file at a path on this machine and moves it out of its folder. */
    readonly sealFile: (
      project: string,
      filePath: string,
      label?: SealLabelChoice,
    ) => Effect.Effect<SealFileResult>;
    /** Seals several files where they lie. One that fails leaves the others sealed. */
    readonly sealFiles: (
      project: string,
      filePaths: ReadonlyArray<string>,
      label?: SealLabelChoice,
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["sealFiles"]>>>;
    /** What a provider would be told each of these file names is. Null: it cannot be checked now. */
    readonly sealLabels: (
      names: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string | null>>;
    /** The person's choice for a sealed file: its handle and type alone, or its masked name. */
    readonly setSealedLabel: (
      project: string,
      handle: string,
      neutral: boolean,
    ) => Effect.Effect<boolean>;
    /** A project's sealed files and folders as an agent is told them: never a file's own name. */
    readonly sealedForAgents: (
      project: string,
      cwd: string | null,
    ) => Effect.Effect<ReturnType<PrivacyController["sealedForAgents"]>>;
    /** Puts a sealed file back where it was. Never offered to an agent: it would undo sealing. */
    readonly unsealFile: (project: string, handle: string) => Effect.Effect<UnsealFileResult>;
    /** Before sealing a folder or several files: how many, and what the person is told. */
    readonly inspectSealTargets: (
      target: Parameters<PrivacyController["inspectSealTargets"]>[0],
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["inspectSealTargets"]>>>;
    /** Whether a turn started in the project while these files, once sealed, were back in it. */
    readonly openedToTurns: (
      project: string,
      target: Parameters<PrivacyController["openedToTurns"]>[1],
    ) => Effect.Effect<boolean>;
    /** Seals a subfolder of `root`, the project's folder: its files now and as they arrive. */
    readonly sealFolder: (
      project: string,
      root: string,
      folder: string,
      options?: { readonly neutralLabels?: boolean },
    ) => Effect.Effect<SealFolderResult>;
    /** Puts a sealed folder's files back. Never offered to an agent. */
    readonly unsealFolder: (project: string, folder: string) => Effect.Effect<UnsealFolderResult>;
    /** Seals what has appeared in a project's sealed folders, as before an agent's turn. */
    readonly sealedFoldersBeforeTurn: (project: string) => Effect.Effect<SealedFolderGate>;
    /** Reads a sealed file that has no text yet, from the copy kept when it was sealed. */
    readonly readSealed: (
      project: string,
      handle: string,
    ) => Effect.Effect<Awaited<ReturnType<PrivacyController["readSealed"]>>>;
    /** What one turn asked of sealed files, for the person at this computer. */
    readonly sealedTurn: (runId: string) => Effect.Effect<SealedTurnActivity | undefined>;
    readonly sealedListing: (project: string) => Effect.Effect<PrivacySealedListing>;
    readonly resetSealedLimits: (project: string) => Effect.Effect<void>;
    /** Every answer agents were given in clear about a project's sealed documents. */
    readonly sealedClearAnswers: (
      project: string,
    ) => Effect.Effect<ReturnType<PrivacyController["sealedClearAnswers"]>>;
    /** A finished file that holds sealed values, and their sources, for the person. Never for an agent. */
    readonly sealedOutputDetail: (
      project: string,
      name: string,
    ) => Effect.Effect<ReturnType<PrivacyController["sealedOutputDetail"]>>;
    /** Finished files whose draft `read_sealed_draft` can give back. */
    readonly sealedDrafts: (project: string) => Effect.Effect<ReadonlyArray<string>>;
    /** What `read_sealed_draft` gives back: stand-ins and markers, never a value. */
    readonly sealedDraft: (project: string, name: string) => Effect.Effect<string | undefined>;
    /** What the `ask_documents` tool answers. */
    readonly askDocuments: (input: PrivacyAskInput) => Effect.Effect<AskAnswer>;
    /** Evaluation only: the worker's own words about each document, unchecked. */
    readonly askDocumentsFreeText: (input: PrivacyAskInput) => Effect.Effect<AskAnswer>;
    /** What the `fill_sealed` tool does. */
    readonly fillSealed: (
      project: string,
      name: string,
      template: string,
    ) => Effect.Effect<ReturnType<PrivacyController["fillSealed"]>>;
    /**
     * A count that grows with each change to what is sealed: the count as it stands, then each
     * new count. Clients read their sealed lists again on each one.
     */
    readonly sealedChanges: Stream.Stream<number>;
  }
>()("t3/privacy/PrivacyGateway") {}

/**
 * Counts changes to sealed state for the clients that show it. `changed` is called from the
 * gateway's own code, outside any fiber. Sliding: each count means "read again", so a subscriber
 * that falls behind is owed the newest and none before it.
 */
export const makeSealedChanges = Effect.gen(function* () {
  const counts = yield* PubSub.sliding<number>(1);
  // Started from the clock, so a count after a restart is never one an earlier server sent.
  let revision = yield* Clock.currentTimeMillis;
  return {
    changed: (): void => {
      revision += 1;
      PubSub.publishUnsafe(counts, revision);
    },
    // Subscribed before the count is read, so a change in between is not missed.
    stream: Stream.unwrap(
      Effect.map(PubSub.subscribe(counts), (subscription) =>
        Stream.concat(
          Stream.sync(() => revision),
          Stream.fromSubscription(subscription),
        ),
      ),
    ),
  };
});

/** The turn record as it is kept: counts by kind, and no stand-in. */
export const turnRecordOf = (
  tally: TurnTally,
): Extract<PrivacyTurnRecord, { readonly state: "masked" }> => ({
  state: "masked",
  ...(tally.removed ? { removed: true } : {}),
  replaced: standInsByKind(tally.replaced),
  refused: tally.refused,
  withheld: tally.withheld,
});

interface TurnInput {
  readonly runId: string;
  /** The thread the turn ran in: sealed files are asked about in its name. */
  readonly threadId: string;
  readonly driver: string;
  /** The chat's own mode when the turn ended. Unset: masked. */
  readonly chatMode?: ChatPrivacyMode;
  /** What the turn came to in the chat's de-identified copy, when it ran in one. */
  readonly copy?: { readonly files: number; readonly carried: number; readonly held: number };
}

/** What to keep on a turn that just ended, or undefined when there is nothing to say. */
export const recordTurnWith = (
  controller: Pick<PrivacyController, "takeTurn" | "takeSealedTurn" | "status">,
  input: TurnInput,
): PrivacyTurnRecord | undefined => {
  const chat = chatRecordWith(controller, input);
  const activity = controller.takeSealedTurn(input.runId, input.threadId);
  if (activity === undefined) return chat;
  return {
    // A turn that asked about sealed files has a record even when nothing was handed over.
    ...(chat ?? { state: "masked", replaced: [], refused: 0, withheld: 0 }),
    sealedFiles: {
      asked: activity.asked.slice(0, MAX_TURN_SEALED_HANDLES).map((document) => document.handle),
      askedCount: activity.asked.length,
      clear: activity.answers.length,
    },
  };
};

const chatRecordWith = (
  controller: Pick<PrivacyController, "takeTurn" | "status">,
  input: TurnInput,
): PrivacyTurnRecord | undefined => {
  // What the app replaced before handing over, and what the copy holds, was counted under the
  // chat's own name. A turn that was refused before it started has its refusal there too.
  const counted = controller.takeTurn(input.runId, copySessionName(input.threadId));
  if (input.copy !== undefined || counted !== undefined) {
    return {
      ...turnRecordOf(
        counted ?? {
          refused: 0,
          replaced: [],
          withheld: 0,
          removed: input.chatMode === "redacted",
        },
      ),
      ...(input.copy === undefined ? {} : { copy: input.copy }),
    };
  }
  const status = controller.status();
  if (status.mode === "off") return { state: "unmasked", reason: "off" };
  if (status.directProviders.includes(input.driver)) return { state: "unmasked", reason: "direct" };
  if (input.chatMode === "unmasked") return { state: "unmasked", reason: "chat" };
  // A masked chat's turn that never reached a copy: it did not start, and sent nothing.
  return undefined;
};

type ControllerProviders = ReturnType<PrivacyController["providers"]>;
type ControllerHealth = Awaited<ReturnType<PrivacyController["testProvider"]>>;

/** A health result as it is sent: what a worker's test also found stays on the server. */
const publicHealth = (health: ControllerHealth): PrivacyProviderHealth => ({
  ok: health.ok,
  kind: health.kind,
  message: health.message,
  ...(health.host === undefined ? {} : { host: health.host }),
  ...(health.status === undefined ? {} : { status: health.status }),
  latencyMs: Math.round(health.latencyMs),
});

const publicProvider = (detail: ControllerProviders["ocr"]): PrivacyProviders["ocr"] => ({
  config: detail.config,
  catalog: detail.catalog.map((entry) => ({
    id: entry.id,
    label: entry.label,
    description: entry.description,
    capabilities: entry.capabilities,
    ...(entry.docsUrl === undefined ? {} : { docsUrl: entry.docsUrl }),
    fields: entry.fields.map((field) => ({
      name: field.name,
      in: field.in,
      label: field.label,
      input: field.input,
      required: field.required,
      ...(field.oneOf === undefined ? {} : { oneOf: field.oneOf }),
      ...(field.options === undefined ? {} : { options: field.options }),
      ...(field.placeholder === undefined ? {} : { placeholder: field.placeholder }),
      ...(field.help === undefined ? {} : { help: field.help }),
    })),
  })),
});

/** The three services as they are sent to a settings screen. */
const publicProviders = (providers: ControllerProviders): PrivacyProviders => ({
  ocr: publicProvider(providers.ocr),
  detect: publicProvider(providers.detect),
  worker: publicProvider(providers.worker),
});

let offered: () => boolean = () => false;
/**
 * Whether the reading tool is offered now, for a tool's listing, which runs outside any fiber
 * that could ask the service. False until the gateway has started.
 */
export const readingToolOffered = (): boolean => offered();

let workerOffered: () => boolean = () => false;
let workerFreeText: () => boolean = () => false;
/** Whether the tools that ask about sealed documents are offered now. See `readingToolOffered`. */
export const sealedToolsOffered = (): boolean => workerOffered();
/** Evaluation only: the worker answers in its own prose, unchecked. */
export const workerAnswersInFreeText = (): boolean => workerFreeText();

/**
 * Evaluation only. Read once from `DOEDESK_EVAL_*` at startup, so nothing in the app can turn
 * them on. The files they name hold confidential text; the two `WORKER_*` switches weaken the
 * worker on purpose. `PrivacyEvaluationOptions` says what each one does.
 */
export const evaluationOptionsFromEnvironment = (
  environment: NodeJS.ProcessEnv,
): PrivacyEvaluationOptions | undefined => {
  const path = (name: string) => environment[name]?.trim() || undefined;
  const options = {
    eventsPath: path("DOEDESK_EVAL_EVENTS_FILE"),
    workerPath: path("DOEDESK_EVAL_WORKER_FILE"),
    workerUnchecked: environment.DOEDESK_EVAL_WORKER_UNCHECKED?.trim() === "1",
    workerFreeText: environment.DOEDESK_EVAL_WORKER_FREETEXT?.trim() === "1",
    browserAtSource: environment.DOEDESK_EVAL_BROWSER_AT_SOURCE?.trim() === "1",
  };
  return options.workerUnchecked ||
    options.workerFreeText ||
    options.browserAtSource ||
    options.eventsPath !== undefined ||
    options.workerPath !== undefined
    ? options
    : undefined;
};

/** The name a chat that runs in a copy goes by in the turn ledger: it names no provider conversation. */
export const copySessionName = (threadId: string): string => `copy:${threadId}`;

/**
 * How the app masks text it hands to an AI tool itself for a chat in this mode: with stand-ins
 * that are put back in the answer, or with redaction labels that are not. It fails closed, like
 * a copy: text that cannot be checked is not handed over.
 */
export const appTextMaskingWith = (
  controller: Pick<PrivacyController, "deidentifyContext">,
  mode: "masked" | "redacted",
): AppTextMasking => ({
  mask: async (text) => {
    const context = controller.deidentifyContext();
    if (context === undefined) {
      throw new MaskingRefusedError("DoeDesk did not send this: masking is not ready.");
    }
    return (await maskForCopy(context.pseudonymizer, mode, text)).text;
  },
  restore: (value) => {
    const context = controller.deidentifyContext();
    return context === undefined
      ? value
      : makeMaskingCore({ pseudonymizer: context.pseudonymizer }).restore(value);
  },
});

/** For tests of code that only tells the gateway which chat a provider conversation belongs to. */
export const layerTest = Layer.mock(PrivacyGateway)({
  // Privacy is off in these tests: the browser tools answer as written.
  browserFor: () => Effect.undefined,
  maskingFor: () => Effect.succeed({ kind: "off" as const }),
  textMasking: () => Effect.undefined,
});

/**
 * Evaluation only (`DOEDESK_EVAL_SEALED_ASK_FREELY=1`): agents get `ask_documents` without the
 * instruction to ask the minimum, to measure what that instruction changes.
 */
export const sealedAskFreelyFromEnvironment = (environment: NodeJS.ProcessEnv): boolean =>
  environment.DOEDESK_EVAL_SEALED_ASK_FREELY?.trim() === "1";

const documentOutcome = (operation: "read" | "mask" | "seal", outcome: string) =>
  Effect.flatMap(Effect.serviceOption(AnalyticsService.AnalyticsService), (analytics) =>
    Option.isSome(analytics)
      ? analytics.value.record("document.processed", { operation, outcome }).pipe(Effect.asVoid)
      : Effect.void,
  );

const reportDocument =
  (operation: "read" | "mask" | "seal") =>
  (result: { readonly ok: boolean; readonly kind?: string }) =>
    documentOutcome(operation, result.ok ? "success" : (result.kind ?? "failed"));

/** The service over a running controller: what the transport handlers and the tools call. */
export const serviceOver = (
  controller: PrivacyController,
  changes: Pick<PrivacyGateway["Service"], "routingChanges" | "sealedChanges">,
): PrivacyGateway["Service"] =>
  PrivacyGateway.of({
    maskingFor: Effect.fn("PrivacyGateway.maskingFor")((driver: string, instanceId?: string) =>
      Effect.sync((): ChatMasking => {
        const status = controller.status();
        // Masking off, or off for this provider, is plain: the agent works in the real folder.
        if (status.mode === "off" || status.directProviders.includes(driver)) {
          return { kind: "off" };
        }
        // The one answer to "can this tool be kept in a copy here": the seam every provider asks.
        const confinement = providerConfinement(driver, instanceId);
        return confinement.confinable
          ? { kind: "copy" }
          : { kind: "unconfinable", reason: confinement.reason };
      }),
    ),
    textMasking: Effect.fn("PrivacyGateway.textMasking")((mode: ChatPrivacyMode) =>
      Effect.sync(() =>
        mode === "unmasked" || controller.status().mode === "off"
          ? undefined
          : appTextMaskingWith(controller, mode),
      ),
    ),
    noteCopyTurn: Effect.fn("PrivacyGateway.noteCopyTurn")((threadId, part) =>
      Effect.sync(() => controller.noteCopyTurn(copySessionName(threadId), part)),
    ),
    status: Effect.sync(() => controller.status()),
    configure: Effect.fn("PrivacyGateway.configure")((input: PrivacyConfigureInput) =>
      Effect.promise(() => controller.configure(input)),
    ),
    signIn: Effect.fn("PrivacyGateway.signIn")((input: PrivacySignInInput) =>
      Effect.promise(() => controller.signIn(input)),
    ),
    account: Effect.fn("PrivacyGateway.account")((input: PrivacyAccountInput) =>
      Effect.promise(() => controller.account(input)),
    ),
    saveProfile: Effect.fn("PrivacyGateway.saveProfile")((input: PrivacyProfileInput) =>
      Effect.promise(() => controller.saveProfile(input)),
    ),
    setPreference: Effect.fn("PrivacyGateway.setPreference")((input: PrivacyPreferenceInput) =>
      Effect.sync(() => controller.setPreference(input)),
    ),
    routingChanges: changes.routingChanges,
    accountToken: Effect.fn("PrivacyGateway.accountToken")((audience: string) =>
      Effect.promise(() => controller.accountToken(audience)),
    ),
    recordTurn: Effect.fn("PrivacyGateway.recordTurn")((input) =>
      Effect.sync(() => recordTurnWith(controller, input)),
    ),
    turnValues: Effect.fn("PrivacyGateway.turnValues")((runId: string) =>
      Effect.sync(() => controller.turnValues(runId)),
    ),
    knownValues: Effect.fn("PrivacyGateway.knownValues")((runIds?: ReadonlyArray<string>) =>
      Effect.sync(() => controller.knownValues(runIds)),
    ),
    readMasked: Effect.fn("PrivacyGateway.readMasked")((bytes: Buffer, mediaType: string) =>
      Effect.promise(() => controller.readMasked(bytes, mediaType)).pipe(
        Effect.tap(reportDocument("mask")),
      ),
    ),
    browserFor: Effect.fn("PrivacyGateway.browserFor")(
      (provider: string | undefined, chatMode: ChatPrivacyMode | undefined) =>
        Effect.sync(() => controller.browserFor(provider, chatMode)),
    ),
    deidentifyContext: Effect.sync(() => controller.deidentifyContext()),
    redactions: Effect.sync(() => controller.redactions()),
    redactionFile: Effect.fn("PrivacyGateway.redactionFile")((id: string, part: "image" | "text") =>
      Effect.sync(() => controller.redactionFile(id, part)),
    ),
    clearRedactions: Effect.sync(() => controller.clearRedactions()),
    vault: Effect.sync(() => controller.vault()),
    unmaskedValues: Effect.sync(() => controller.unmaskedValues()),
    setValueMasked: Effect.fn("PrivacyGateway.setValueMasked")((token: string, masked: boolean) =>
      Effect.sync(() => controller.setValueMasked(token, masked)),
    ),
    stopMaskingValue: Effect.fn("PrivacyGateway.stopMaskingValue")((value: string) =>
      Effect.promise(() => controller.stopMaskingValue(value)),
    ),
    maskValueAgain: Effect.fn("PrivacyGateway.maskValueAgain")((value: string) =>
      Effect.sync(() => controller.maskValueAgain(value)),
    ),
    unpinValue: Effect.fn("PrivacyGateway.unpinValue")((token: string) =>
      Effect.sync(() => controller.unpinValue(token)),
    ),
    configureWorker: Effect.fn("PrivacyGateway.configureWorker")((input: PrivacyWorkerInput) =>
      Effect.promise(() => controller.configureWorker(input)),
    ),
    providers: Effect.sync(() => publicProviders(controller.providers())),
    configureProvider: Effect.fn("PrivacyGateway.configureProvider")(
      (input: PrivacyProviderInput) =>
        Effect.promise(() => controller.configureProvider(input)).pipe(
          Effect.map(({ health, ...outcome }) => ({
            ...outcome,
            ...(health === undefined ? {} : { health: publicHealth(health) }),
          })),
        ),
    ),
    testProvider: Effect.fn("PrivacyGateway.testProvider")((input: PrivacyProviderInput) =>
      Effect.promise(() => controller.testProvider(input)).pipe(Effect.map(publicHealth)),
    ),
    documentText: Effect.fn("PrivacyGateway.documentText")((name: string, bytes: Buffer) =>
      Effect.promise(() => controller.documentText(name, bytes)).pipe(
        Effect.tap(reportDocument("read")),
      ),
    ),
    sealDocument: Effect.fn("PrivacyGateway.sealDocument")(
      (project: string, name: string, bytes: Buffer, label?: SealLabelChoice) =>
        Effect.promise(() => controller.sealDocument(project, name, bytes, undefined, label)).pipe(
          Effect.tap(reportDocument("seal")),
        ),
    ),
    sealLabels: Effect.fn("PrivacyGateway.sealLabels")((names: ReadonlyArray<string>) =>
      Effect.promise(() => controller.sealLabels(names)),
    ),
    setSealedLabel: Effect.fn("PrivacyGateway.setSealedLabel")(
      (project: string, handle: string, neutral: boolean) =>
        Effect.promise(() => controller.setSealedLabel(project, handle, neutral)),
    ),
    sealedForAgents: Effect.fn("PrivacyGateway.sealedForAgents")(
      (project: string, cwd: string | null) =>
        Effect.sync(() => controller.sealedForAgents(project, cwd)),
    ),
    sealedListing: Effect.fn("PrivacyGateway.sealedListing")((project: string) =>
      Effect.sync(() => controller.sealedListing(project)),
    ),
    attachedFileInFolder: Effect.fn("PrivacyGateway.attachedFileInFolder")(
      (root: string, name: string, sha256: string, size: number) =>
        Effect.promise(() => controller.attachedFileInFolder(root, name, sha256, size)),
    ),
    sealAttached: Effect.fn("PrivacyGateway.sealAttached")(
      (
        project: string,
        root: string | null,
        name: string,
        bytes: Buffer,
        label?: SealLabelChoice,
        madeFrom?: Parameters<PrivacyController["sealAttached"]>[5],
      ) =>
        Effect.promise(() =>
          controller.sealAttached(project, root, name, bytes, label, madeFrom),
        ).pipe(Effect.tap(reportDocument("seal"))),
    ),
    sealFile: Effect.fn("PrivacyGateway.sealFile")(
      (project: string, filePath: string, label?: SealLabelChoice) =>
        Effect.promise(() => controller.sealFile(project, filePath, label)).pipe(
          Effect.tap(reportDocument("seal")),
        ),
    ),
    sealFiles: Effect.fn("PrivacyGateway.sealFiles")(
      (project: string, filePaths: ReadonlyArray<string>, label?: SealLabelChoice) =>
        Effect.promise(() => controller.sealFiles(project, filePaths, label)).pipe(
          Effect.tap((result) =>
            documentOutcome("seal", result.failed.length === 0 ? "success" : "failed"),
          ),
        ),
    ),
    unsealFile: Effect.fn("PrivacyGateway.unsealFile")((project: string, handle: string) =>
      Effect.promise(() => controller.unsealFile(project, handle)),
    ),
    readSealed: Effect.fn("PrivacyGateway.readSealed")((project: string, handle: string) =>
      Effect.promise(() => controller.readSealed(project, handle)),
    ),
    inspectSealTargets: Effect.fn("PrivacyGateway.inspectSealTargets")(
      (target: Parameters<PrivacyController["inspectSealTargets"]>[0]) =>
        Effect.promise(() => controller.inspectSealTargets(target)),
    ),
    openedToTurns: Effect.fn("PrivacyGateway.openedToTurns")(
      (project: string, target: Parameters<PrivacyController["openedToTurns"]>[1]) =>
        Effect.sync(() => controller.openedToTurns(project, target)),
    ),
    sealFolder: Effect.fn("PrivacyGateway.sealFolder")(
      (
        project: string,
        root: string,
        folder: string,
        options?: { readonly neutralLabels?: boolean },
      ) =>
        Effect.promise(() => controller.sealFolder(project, root, folder, options)).pipe(
          Effect.tap(reportDocument("seal")),
        ),
    ),
    unsealFolder: Effect.fn("PrivacyGateway.unsealFolder")((project: string, folder: string) =>
      Effect.promise(() => controller.unsealFolder(project, folder)),
    ),
    sealedFoldersBeforeTurn: Effect.fn("PrivacyGateway.sealedFoldersBeforeTurn")(
      (project: string) => Effect.promise(() => controller.sealedFoldersBeforeTurn(project)),
    ),
    sealedTurn: Effect.fn("PrivacyGateway.sealedTurn")((runId: string) =>
      Effect.sync(() => controller.sealedTurn(runId)),
    ),
    resetSealedLimits: Effect.fn("PrivacyGateway.resetSealedLimits")((project: string) =>
      Effect.sync(() => controller.resetSealedLimits(project)),
    ),
    sealedClearAnswers: Effect.fn("PrivacyGateway.sealedClearAnswers")((project: string) =>
      Effect.sync(() => controller.sealedClearAnswers(project)),
    ),
    sealedOutputDetail: Effect.fn("PrivacyGateway.sealedOutputDetail")(
      (project: string, name: string) =>
        Effect.sync(() => controller.sealedOutputDetail(project, name)),
    ),
    sealedDrafts: Effect.fn("PrivacyGateway.sealedDrafts")((project: string) =>
      Effect.sync(() => controller.sealedDrafts(project)),
    ),
    sealedDraft: Effect.fn("PrivacyGateway.sealedDraft")((project: string, name: string) =>
      Effect.sync(() => controller.sealedDraft(project, name)),
    ),
    askDocuments: Effect.fn("PrivacyGateway.askDocuments")((input: PrivacyAskInput) =>
      Effect.promise(() => controller.askDocuments(input)),
    ),
    askDocumentsFreeText: Effect.fn("PrivacyGateway.askDocumentsFreeText")(
      (input: PrivacyAskInput) => Effect.promise(() => controller.askDocumentsFreeText(input)),
    ),
    fillSealed: Effect.fn("PrivacyGateway.fillSealed")(
      (project: string, name: string, template: string) =>
        Effect.sync(() => controller.fillSealed(project, name, template)),
    ),
    sealedChanges: changes.sealedChanges,
  });

/**
 * Starts privacy and returns its service. Run this before any provider is set up: a provider
 * captures its process environment when it is created, and the one switch DoeDesk may add to it
 * (usage reports off) has to be known by then.
 */
export const make = Effect.fn("PrivacyGateway.make")(function* (stateDirectory: string) {
  const platform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  const evaluation = evaluationOptionsFromEnvironment(hostEnvironment);
  if (sealedAskFreelyFromEnvironment(hostEnvironment)) {
    yield* Effect.logWarning("Sealed documents: agents are not told to ask the minimum");
  }
  if (evaluation !== undefined) {
    yield* Effect.logWarning("Privacy evaluation switches are on", {
      eventsFile: evaluation.eventsPath ?? null,
      workerFile: evaluation.workerPath ?? null,
      workerUnchecked: evaluation.workerUnchecked,
      workerFreeText: evaluation.workerFreeText,
      browserAtSource: evaluation.browserAtSource,
    });
  }
  // Unbounded: each change names its own providers, so none may be dropped. Changes are rare.
  const routingChanges = yield* PubSub.unbounded<(provider: string) => boolean>();
  const sealedChanges = yield* makeSealedChanges;
  const controller = yield* Effect.acquireRelease(
    Effect.promise(() =>
      startPrivacyController({
        dataDirectory: `${stateDirectory}/privacy`,
        onRoutingChange: (changed) => PubSub.publishUnsafe(routingChanges, changed),
        platform,
        appVersion: packageJson.version,
        evaluation,
        workspaceRoots: agentWorkspaceRoots,
        hostEnvironment,
        onSealChange: sealChanged,
        onSealedListingChange: sealedChanges.changed,
      }),
    ),
    (running) => Effect.promise(() => running.close()),
  );
  setProviderEnvironmentOverlay(() => controller.environmentFor(undefined));
  setSealedFilesSource((project, cwd) => ({
    ...controller.sealedForAgents(project, cwd),
    askOffered: controller.workerOffered(),
  }));
  setSealedFolderLookup(controller.sealedFolderContaining);
  setSealedFolderPaths(controller.sealedFolderPaths);
  setSealedProjectCheck(controller.hasSealed);
  setSealedFolderChecks({
    beforeTurn: controller.sealedFoldersBeforeTurn,
    sweepSoon: controller.sweepSealedFoldersSoon,
  });
  offered = () => {
    const status = controller.status();
    return status.active && status.readingTool;
  };
  workerOffered = () => controller.workerOffered();
  workerFreeText = () => controller.workerFreeText();
  return serviceOver(controller, {
    routingChanges: Stream.fromPubSub(routingChanges),
    sealedChanges: sealedChanges.stream,
  });
});

/**
 * A provider process keeps the environment it was started with. When the person turns usage
 * reports off or on, the instances are rebuilt, which ends their running processes, so the next
 * one starts with the switch as chosen.
 */
/** The instances of the providers whose environment changed. */
const instancesToRestart = <Id>(
  instances: ReadonlyArray<{ readonly instanceId: Id; readonly driverKind: string }>,
  changed: (provider: string) => boolean,
): ReadonlyArray<Id> =>
  instances.flatMap((instance) => (changed(instance.driverKind) ? [instance.instanceId] : []));

export const layerRoutingWatcher = Layer.effectDiscard(
  Effect.gen(function* () {
    const privacy = yield* PrivacyGateway;
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const mutator = yield* ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator;
    yield* privacy.routingChanges.pipe(
      Stream.runForEach((changed) =>
        registry.listInstances.pipe(
          Effect.flatMap((instances) => mutator.rebuild(instancesToRestart(instances, changed))),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);
