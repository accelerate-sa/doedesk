import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type ChatAttachment, type ModelSelection, TextGenerationError } from "@t3tools/contracts";
import { formatGeneratedBranchName, sanitizeFeatureBranchName } from "@t3tools/shared/git";
import { extractJsonObject } from "@t3tools/shared/schemaJson";

import { appTextMaskingFor } from "./instanceEnvironment.ts";
import type { ProviderTextGeneration } from "./textGeneration.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildPrContentPrompt,
  buildReviewGuidePrompt,
  buildThreadTitlePrompt,
} from "./textGenerationPrompts.ts";
import {
  sanitizeCommitSubject,
  sanitizePrTitle,
  sanitizeThreadTitle,
} from "./textGenerationUtils.ts";

export const TranscriptionPostProcessingOutput = Schema.Struct({ transcription: Schema.String });

export type Operation = keyof ProviderTextGeneration;

export interface Request<S extends Schema.Top> {
  readonly operation: Operation;
  readonly cwd: string;
  readonly prompt: string;
  readonly outputSchema: S;
  readonly modelSelection: ModelSelection;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** Investigate cwd with read-only tools across turns; fail if the runner cannot guarantee read-only access. */
  readonly investigate?:
    | {
        readonly timeoutMs: number;
        /** cwd holds the content under review; paths the user configured resolve here instead. */
        readonly projectCwd: string;
      }
    | undefined;
  /**
   * The app masked the prompt itself (`withAppMasking`) and nothing rewrites the request on its
   * way: the program is started in an empty folder and reads no file of the person's.
   */
  readonly appMasked?: true | undefined;
}

const INVESTIGATION_TIMEOUT_MS = 15 * 60_000;

export const investigationUnsupported = (operation: Operation, provider: string) =>
  new TextGenerationError({
    operation,
    detail: `${provider} cannot investigate a checkout read-only. Choose another review guide model, or source control writer model when none is set.`,
  });

export type Runner = <S extends Schema.Top>(
  request: Request<S>,
) => Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]>;

export const withoutInvestigation =
  (provider: string, run: Runner): Runner =>
  (request) =>
    request.investigate
      ? Effect.fail(investigationUnsupported(request.operation, provider))
      : run(request);

/**
 * For a provider whose requests nothing rewrites on the network: the app masks the prompt before
 * the program is started and restores the answer. Images are not sent: no text stands in for
 * them here. An investigation reads the person's real files with the program's own tools, which
 * nothing masks, so it is refused and the person told why.
 */
export const withAppMasking =
  (provider: string, label: string, run: Runner): Runner =>
  (request) => {
    const masking = appTextMaskingFor(provider);
    if (masking === undefined) return run(request);
    if (request.investigate) {
      return Effect.fail(
        new TextGenerationError({
          operation: request.operation,
          detail: `${label} writes a review guide by reading the checkout's real files, which cannot be masked. Turn masking off for ${label} to have one written, or choose a review guide model of another provider.`,
        }),
      );
    }
    return Effect.tryPromise({
      try: () => masking.mask(request.prompt),
      catch: (cause) =>
        new TextGenerationError({
          operation: request.operation,
          detail: cause instanceof Error ? cause.message : "DoeDesk could not mask this text.",
          cause,
        }),
    }).pipe(
      Effect.flatMap((prompt) =>
        run({
          ...request,
          prompt,
          attachments: undefined,
          investigate: undefined,
          appMasked: true,
        }),
      ),
      Effect.map(masking.restore),
    );
  };

export const decodeJsonReply = <S extends Schema.Top>(
  request: Pick<Request<S>, "operation" | "outputSchema">,
  provider: string,
  text: string,
) => {
  const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(request.outputSchema));
  return decodeOutput(extractJsonObject(text)).pipe(
    Effect.mapError(
      (cause) =>
        new TextGenerationError({
          operation: request.operation,
          detail: `${provider} returned invalid structured output.`,
          cause,
        }),
    ),
  );
};

/** Everything of a thread that a title request carries, as one text. */
export const threadTitleSource = (input: {
  readonly message: string;
  readonly forkSource?: { readonly title: string; readonly history: string } | undefined;
  readonly linkedContext?: string | undefined;
  readonly attachments?: ReadonlyArray<{ readonly name: string }> | undefined;
}): string =>
  [
    input.message,
    input.forkSource?.title,
    input.forkSource?.history,
    input.linkedContext,
    ...(input.attachments ?? []).map((attachment) => attachment.name),
  ]
    .filter((part) => part !== undefined)
    .join("\n");

/** A title that names the titling task: "Thread Title Generation", "Generate Chat Title". */
const TITLES_THE_TITLING =
  /\b(?:thread|chat|conversation)\s+(?:title|titling|naming)\b|\btitle\s+(?:generation|generator|request)\b|\bgenerat\w*\s+(?:an?\s+|the\s+)?(?:thread\s+|chat\s+)?title\b/iu;
const MENTIONS_TITLES = /titl|\b(?:re)?nam(?:e|ed|ing)\b|عنوان|عناوين/iu;

/**
 * The title a model returned, when it is one. `thread` is what the thread says: its message, and
 * what a fork or a link brought. A thread that never mentions titles cannot be about titling.
 */
export const generatedThreadTitle = (raw: string, thread = "") => {
  const title = sanitizeThreadTitle(raw);
  // Some models echo the output schema's key instead of a title.
  if (title.toLowerCase() === "title") {
    return Effect.fail(
      new TextGenerationError({
        operation: "generateThreadTitle",
        detail: 'The model returned the placeholder title "title".',
      }),
    );
  }
  // Given a message with no subject ("Reply OK"), a model titles the one task it can see: its own.
  return TITLES_THE_TITLING.test(title) && !MENTIONS_TITLES.test(thread)
    ? Effect.fail(
        new TextGenerationError({
          operation: "generateThreadTitle",
          detail: "The model titled its own instruction instead of the thread.",
        }),
      )
    : Effect.succeed(title);
};

export function fromRunner(name: string, run: Runner): ProviderTextGeneration {
  const generateCommitMessage: ProviderTextGeneration["generateCommitMessage"] = Effect.fn(
    `${name}.generateCommitMessage`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...buildCommitMessagePrompt({
        branch: input.branch,
        stagedSummary: input.stagedSummary,
        stagedPatch: input.stagedPatch,
        includeBranch: input.includeBranch === true,
        policy: input.policy,
      }),
    });
    return {
      subject: sanitizeCommitSubject(generated.subject),
      body: generated.body.trim(),
      ...("branch" in generated && typeof generated.branch === "string"
        ? { branch: sanitizeFeatureBranchName(generated.branch) }
        : {}),
    };
  });

  const generatePrContent: ProviderTextGeneration["generatePrContent"] = Effect.fn(
    `${name}.generatePrContent`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generatePrContent",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...buildPrContentPrompt({
        baseBranch: input.baseBranch,
        headBranch: input.headBranch,
        commitSummary: input.commitSummary,
        diffSummary: input.diffSummary,
        diffPatch: input.diffPatch,
        policy: input.policy,
        changeRequestTemplate: input.changeRequestTemplate,
        threadContext: input.threadContext,
        producedBy: input.producedBy,
      }),
    });
    return { title: sanitizePrTitle(generated.title), body: generated.body.trim() };
  });

  const generateBranchName: ProviderTextGeneration["generateBranchName"] = Effect.fn(
    `${name}.generateBranchName`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateBranchName",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      attachments: input.attachments,
      ...buildBranchNamePrompt({
        message: input.message,
        attachments: input.attachments,
        naming: input.naming,
      }),
    });
    return { branch: formatGeneratedBranchName(generated.branch, input.naming) };
  });

  const generateThreadTitle: ProviderTextGeneration["generateThreadTitle"] = Effect.fn(
    `${name}.generateThreadTitle`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      attachments: input.attachments,
      ...buildThreadTitlePrompt({
        message: input.message,
        projectTitle: input.projectTitle,
        previousTitle: input.previousTitle,
        forkSource: input.forkSource,
        linkedContext: input.linkedContext,
        attachments: input.attachments,
        instructions: input.instructions,
      }),
    });
    return {
      title: yield* generatedThreadTitle(generated.title, threadTitleSource(input)),
      ...(generated.needsRefinement ? { needsRefinement: true } : {}),
    };
  });

  const generateTranscriptionPostProcessing: ProviderTextGeneration["generateTranscriptionPostProcessing"] =
    Effect.fn(`${name}.generateTranscriptionPostProcessing`)(function* (input) {
      return yield* run({
        operation: "generateTranscriptionPostProcessing",
        cwd: input.cwd,
        prompt: input.prompt,
        outputSchema: TranscriptionPostProcessingOutput,
        modelSelection: input.modelSelection,
      });
    });

  const generateReviewGuide: ProviderTextGeneration["generateReviewGuide"] = Effect.fn(
    `${name}.generateReviewGuide`,
  )(function* (input) {
    return yield* run({
      operation: "generateReviewGuide",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      investigate: { timeoutMs: INVESTIGATION_TIMEOUT_MS, projectCwd: input.projectCwd },
      ...buildReviewGuidePrompt(input),
    });
  });

  return {
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateReviewGuide,
    generateTranscriptionPostProcessing,
  } satisfies ProviderTextGeneration;
}
