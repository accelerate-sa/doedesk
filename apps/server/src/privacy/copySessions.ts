import { type ThreadId, type WorkingCopyStatus } from "@t3tools/contracts";
import { type CopyDisplay, partialPlaceholderStart } from "@t3tools/privacy-gateway";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as WorkingCopies from "./WorkingCopies.ts";

type Runtime = ProviderAdapter.ProviderAdapterSessionRuntime;
type Event = ProviderAdapter.ProviderAdapterEvent;
type Copies = WorkingCopies.WorkingCopies["Service"];

const threadOf = (value: unknown): string | undefined => {
  const threadId = (value as { readonly threadId?: unknown } | null)?.threadId;
  return typeof threadId === "string" ? threadId : undefined;
};

const MAX_REQUESTS = 256;
const MAX_SUBAGENTS = 512;
const MAX_SUBAGENT_DEPTH = 6;

/**
 * A provider session for chats that run in de-identified copies. What the person wrote is masked
 * before the vendor's program gets it; what the program reported is restored before anyone reads
 * it. A chat with no copy passes through untouched. The program's own requests are never seen.
 */
export const carryInCopies = (
  runtime: Runtime,
  copies: Copies,
  /**
   * Told the stand-ins a chat's reply was written with and the person now reads as values. The
   * copy's text files are counted when the turn starts; a PDF, a picture or an Office file is
   * known to hold a stand-in only once the agent writes it.
   */
  noteShown?: (threadId: string, standIns: ReadonlyArray<string>) => Effect.Effect<void>,
): Runtime => {
  /** The chat a question of the agent belongs to: the answer names only the question. */
  const requestThreads = new Map<string, string>();
  /**
   * The chat a subagent of the vendor's program belongs to. It reports under a thread of its
   * own, and works in its parent's copy.
   */
  const parents = new Map<string, string>();
  /** The chat whose copy a thread works in, with what turns its reports into what is read. */
  const copyOf = (threadId: string | undefined) => {
    let current = threadId;
    for (let depth = 0; current !== undefined && depth < MAX_SUBAGENT_DEPTH; depth += 1) {
      const display = copies.display(current);
      if (display !== undefined) return { threadId: current, display };
      current = parents.get(current);
    }
    return undefined;
  };
  const displayOf = (threadId: string | undefined) => copyOf(threadId)?.display;

  const shownMessage = (
    event: Extract<Event, { readonly type: "message.updated" }>,
    display: CopyDisplay,
  ): Event => {
    const text = display.text(event.message.text);
    // The start of a stand-in at the end of a text still arriving is not shown half made.
    const cut = event.message.streaming ? partialPlaceholderStart(text) : -1;
    return {
      ...event,
      message: { ...event.message, text: cut < 0 ? text : text.slice(0, cut) },
    };
  };

  const shown = (event: Event): Event => {
    switch (event.type) {
      case "app_thread.created": {
        const { lineage } = event.appThread;
        if (lineage.relationshipToParent === "subagent" && lineage.parentThreadId !== null) {
          parents.set(event.appThread.id, lineage.parentThreadId);
          for (const oldest of parents.keys()) {
            if (parents.size <= MAX_SUBAGENTS) break;
            parents.delete(oldest);
          }
        }
        const display = displayOf(event.appThread.id);
        return display === undefined
          ? event
          : {
              ...event,
              appThread: { ...event.appThread, title: display.text(event.appThread.title) },
            };
      }
      case "message.updated": {
        const display = displayOf(event.message.threadId);
        return display === undefined ? event : shownMessage(event, display);
      }
      case "turn_item.updated": {
        const display = displayOf(event.turnItem.threadId);
        return display === undefined ? event : { ...event, turnItem: display.deep(event.turnItem) };
      }
      case "runtime_request.updated": {
        const threadId = threadOf(event.runtimeRequest) ?? event.threadId;
        if (threadId === undefined) return event;
        requestThreads.set(event.runtimeRequest.id, threadId);
        for (const oldest of requestThreads.keys()) {
          if (requestThreads.size <= MAX_REQUESTS) break;
          requestThreads.delete(oldest);
        }
        const display = displayOf(threadId);
        return display === undefined
          ? event
          : { ...event, runtimeRequest: display.deep(event.runtimeRequest) };
      }
      case "plan.updated": {
        const display = displayOf(threadOf(event.plan));
        return display === undefined ? event : { ...event, plan: display.deep(event.plan) };
      }
      case "subagent.updated": {
        const display = displayOf(threadOf(event.subagent));
        return display === undefined ? event : { ...event, subagent: display.deep(event.subagent) };
      }
      case "command_output.delta": {
        const display = displayOf(event.threadId);
        return display === undefined ? event : { ...event, chunk: display.text(event.chunk) };
      }
      case "prompt_suggestion.updated": {
        const display = displayOf(event.threadId);
        return display === undefined ? event : { ...event, text: display.text(event.text) };
      }
      default:
        return event;
    }
  };

  const carried = (event: Event): Effect.Effect<Event> => {
    if (noteShown === undefined || event.type !== "message.updated") {
      return Effect.succeed(shown(event));
    }
    const copy = copyOf(event.message.threadId);
    if (copy === undefined) return Effect.succeed(event);
    // Read from the text as the agent wrote it: once restored, the stand-ins are gone from it.
    const standIns = copy.display.standIns(event.message.text);
    const restored = shownMessage(event, copy.display);
    return standIns.length === 0
      ? Effect.succeed(restored)
      : Effect.as(noteShown(copy.threadId, standIns), restored);
  };

  const refusedTurn = (
    input: Pick<ProviderAdapter.ProviderAdapterTurnInput, "threadId" | "providerThread" | "runId">,
    cause: unknown,
  ) =>
    new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: runtime.driver,
      threadId: input.threadId,
      providerThreadId: input.providerThread.id,
      runId: input.runId,
      cause,
      refusedBeforePrompt: true,
    });

  /** A turn's input as the agent is given it. Unchanged for a chat with no copy. */
  const handedOver = Effect.fn("copySessions.handedOver")(function* (
    input: ProviderAdapter.ProviderAdapterTurnInput,
  ) {
    if (copies.ofThread(input.threadId) === undefined) return input;
    // History the app carries over is masked like any text; only the person's own words can
    // name a file or come with one.
    const lead = Math.min(input.inlineContextLength ?? 0, input.message.text.length);
    const context = yield* copies.maskText(input.threadId, input.message.text.slice(0, lead));
    const prepared = yield* copies.prepareTurn({
      threadId: input.threadId,
      text: input.message.text.slice(lead),
      attachments: input.message.attachments,
      // A message an agent sent is no way to add a file: only what its own chat was given.
      ...(input.message.createdBy === "user" || input.message.senderThreadId === undefined
        ? {}
        : { fromThreadId: input.message.senderThreadId }),
    });
    const appContext =
      input.appContext === undefined
        ? undefined
        : yield* Effect.forEach(input.appContext, (entry) =>
            Effect.map(copies.maskText(input.threadId, entry.text), (text) => ({ ...entry, text })),
          );
    return {
      ...input,
      message: { ...input.message, text: `${context}${prepared.text}`, attachments: [] },
      ...(input.inlineContextLength === undefined ? {} : { inlineContextLength: context.length }),
      ...(appContext === undefined ? {} : { appContext }),
    };
  });

  const checked = Effect.fn("copySessions.checked")(function* (
    input: ProviderAdapter.ProviderAdapterTurnInput,
  ) {
    const current = yield* WorkingCopies.CheckCurrent;
    if (current === null || copies.ofThread(input.threadId) === undefined) {
      return yield* handedOver(input).pipe(Effect.mapError((cause) => refusedTurn(input, cause)));
    }
    const { threadId, runId } = input;
    // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- Stop aborts I/O before the copy writer can release its lock and close the scope.
    const controller = new AbortController();
    let phase: NonNullable<WorkingCopyStatus["check"]>["phase"] | undefined;
    let waiting = 0;
    const show = () => {
      if (phase && !controller.signal.aborted) {
        copies.noteCheck(threadId, runId, { runId, phase, busy: waiting > 0 });
      }
    };
    const report = Effect.gen(function* () {
      for (const [wait, next] of [
        [3000, "checking"],
        [7000, "longer"],
        [20000, "waiting"],
        [60000, "choice"],
      ] as const) {
        yield* Effect.sleep(wait);
        phase = next;
        show();
      }
    });
    // Stop can land before a provider turn even exists. Let the copy writer unwind under
    // its lock, and verify the attempt once more before handing anything to the adapter.
    const watch = Effect.gen(function* () {
      while (!controller.signal.aborted) {
        yield* Effect.sleep(1000);
        if ((yield* current) === false) controller.abort();
      }
    });
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.forkScoped(report);
        yield* Effect.forkScoped(watch);
        const result = yield* handedOver(input).pipe(
          Effect.provideService(WorkingCopies.TurnCheck, {
            signal: controller.signal,
            waiting: (delta) => {
              const wasWaiting = waiting > 0;
              waiting += delta;
              const isWaiting = waiting > 0;
              if (wasWaiting !== isWaiting && (phase === "waiting" || phase === "choice")) show();
            },
          }),
          Effect.mapError((cause) => refusedTurn(input, cause)),
        );
        if (controller.signal.aborted || !(yield* current)) {
          return yield* refusedTurn(input, new Error("Stopped before sending."));
        }
        return result;
      }),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          controller.abort();
          if (phase) copies.noteCheck(threadId, runId);
        }),
      ),
    );
  });

  const { compactThread, injectHistory, subscribeEvents } = runtime;
  return {
    ...runtime,
    events: Stream.mapEffect(runtime.events, carried),
    ...(subscribeEvents === undefined
      ? {}
      : {
          subscribeEvents: (accept) =>
            Effect.map(subscribeEvents(accept), (subscription) => ({
              ...subscription,
              events: Stream.mapEffect(subscription.events, carried),
            })),
        }),
    ensureThread: (input) =>
      runtime.ensureThread(input).pipe(
        Effect.tap((thread) =>
          Effect.sync(() => {
            const nativeId = thread.nativeThreadRef?.nativeId;
            const cwd = input.runtimePolicy.cwd;
            if (nativeId != null && cwd !== null) {
              copies.noteConversation(input.threadId, nativeId, cwd);
            }
          }),
        ),
      ),
    startTurn: (input) => checked(input).pipe(Effect.flatMap(runtime.startTurn)),
    ...(compactThread === undefined
      ? {}
      : {
          compactThread: (input: ProviderAdapter.ProviderAdapterTurnInput) =>
            checked(input).pipe(Effect.flatMap(compactThread)),
        }),
    steerTurn: (input) =>
      copies.ofThread(input.threadId) === undefined
        ? runtime.steerTurn(input)
        : copies
            .prepareTurn({
              threadId: input.threadId,
              text: input.message.text,
              attachments: input.message.attachments,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterSteerRunError({
                    driver: runtime.driver,
                    providerThreadId: input.providerThread.id,
                    providerTurnId: input.providerTurnId,
                    cause,
                  }),
              ),
              Effect.flatMap((prepared) =>
                runtime.steerTurn({
                  ...input,
                  message: { ...input.message, text: prepared.text, attachments: [] },
                }),
              ),
            ),
    ...(injectHistory === undefined
      ? {}
      : {
          injectHistory: (input: Parameters<NonNullable<Runtime["injectHistory"]>>[0]) => {
            const threadId = input.providerThread.appThreadId;
            if (threadId === null || copies.ofThread(threadId) === undefined) {
              return injectHistory(input);
            }
            return Effect.all({
              context: copies.maskText(threadId, input.context),
              messages: Effect.forEach(input.messages, (message) =>
                Effect.map(copies.maskText(threadId, message.text), (text) => ({
                  ...message,
                  text,
                })),
              ),
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: runtime.driver,
                    detail: "the conversation so far could not be checked for personal data",
                    cause,
                  }),
              ),
              Effect.flatMap((masked) => injectHistory({ ...input, ...masked })),
            );
          },
        }),
    respondToRuntimeRequest: (input) => {
      const threadId = requestThreads.get(input.requestId);
      if (threadId === undefined || copies.ofThread(threadId) === undefined) {
        return runtime.respondToRuntimeRequest(input);
      }
      const masked = (text: string) => copies.maskText(threadId as ThreadId, text);
      return Effect.all({
        feedback: input.feedback === undefined ? Effect.undefined : masked(input.feedback),
        answers:
          input.answers === undefined
            ? Effect.undefined
            : Effect.forEach(Object.entries(input.answers), ([key, value]) =>
                typeof value === "string"
                  ? Effect.map(masked(value), (text) => [key, text] as const)
                  : Array.isArray(value)
                    ? Effect.map(
                        Effect.forEach(value, (item: unknown) =>
                          typeof item === "string" ? masked(item) : Effect.succeed(item),
                        ),
                        (items) => [key, items] as const,
                      )
                    : Effect.succeed([key, value] as const),
              ).pipe(Effect.map((entries) => Object.fromEntries(entries))),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
              driver: runtime.driver,
              requestId: input.requestId,
              cause,
            }),
        ),
        Effect.flatMap(({ feedback, answers }) =>
          runtime.respondToRuntimeRequest({
            ...input,
            ...(feedback === undefined ? {} : { feedback }),
            ...(answers === undefined ? {} : { answers }),
          }),
        ),
      );
    },
    readThreadSnapshot: (input) =>
      runtime.readThreadSnapshot(input).pipe(
        Effect.map((snapshot) => {
          const display = copies.display(input.providerThread.appThreadId ?? "");
          return display === undefined
            ? snapshot
            : {
                ...snapshot,
                messages: snapshot.messages.map((message) => ({
                  ...message,
                  text: display.text(message.text),
                })),
              };
        }),
      ),
  };
};
