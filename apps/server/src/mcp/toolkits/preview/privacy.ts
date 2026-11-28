import {
  OrchestratorMcpFailure,
  type PreviewAutomationError,
  type PreviewAutomationOperation,
} from "@t3tools/contracts";
import {
  BROWSER_NOTES,
  type BrowserChatMode,
  type BrowserDeidentifier,
  REDACTED_LABEL,
  siteOf,
} from "@t3tools/privacy-gateway";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PrivacyGateway from "../../../privacy/PrivacyGateway.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import type * as McpInvocationContext from "../../McpInvocationContext.ts";

/**
 * What stands between the browser and the agent in a Masked or Redacted chat. The browser runs
 * wherever the tab is (this server, or a desktop app connected to it); de-identification always
 * runs here, on the computer the chat runs on, where the vault is.
 */
export interface PreviewGuard {
  readonly mode: BrowserChatMode;
  readonly tools: BrowserDeidentifier;
}

export type PreviewGuardServices =
  | PrivacyGateway.PrivacyGateway
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ThreadManagementService.ThreadManagementService;

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** The guard for the calling chat, or undefined when its browser tools answer as written. */
export const guardOf = Effect.fn("PreviewToolkit.guardOf")(function* (
  scope: McpInvocationContext.McpThreadInvocationScope,
) {
  const privacy = yield* PrivacyGateway.PrivacyGateway;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  // A chat whose mode cannot be read is masked, like any chat nobody chose a mode for.
  const chatMode = yield* threads.getThreadShell(scope.thread.threadId).pipe(
    Effect.map((shell) => shell?.privacyMode ?? "masked"),
    Effect.orElseSucceed(() => "masked" as const),
  );
  const instance = yield* registry.getInstance(scope.thread.providerInstanceId);
  return yield* privacy.browserFor(instance?.driverKind, chatMode);
});

/** Text a tool input may hold a stand-in or a redaction label in. */
const mayHoldStandIn = (input: unknown): boolean => {
  const text = JSON.stringify(input ?? null);
  return text.includes("DOE_") || text.includes(REDACTED_LABEL);
};

/**
 * The input as the browser gets it: stand-ins turned back into values where the restore rule
 * allows (`packages/privacy-gateway/src/browser.ts`), or a refusal that says what to do instead.
 */
export const guardInput = Effect.fn("PreviewToolkit.guardInput")(function* (
  guard: PreviewGuard,
  operation: PreviewAutomationOperation,
  input: unknown,
  currentUrl: Effect.Effect<string | null | undefined>,
) {
  if (operation === "recordingStart" || operation === "recordingStop") {
    return yield* refuse(BROWSER_NOTES.recording);
  }
  if (!mayHoldStandIn(input)) return input;
  const url = yield* currentUrl;
  const outcome = yield* Effect.promise(() =>
    guard.tools.input(operation, input, {
      mode: guard.mode,
      destination: () => Promise.resolve(siteOf(url)),
    }),
  );
  if (outcome.kind === "refused") return yield* refuse(outcome.message);
  return outcome.input;
});

/** The browser cuts page text at this length; a value across the cut would lose its end. */
const PAGE_TEXT_CUT = 20_000;
const CUT_KEYS = ["visibleText", "accessibilityTree"] as const;

const withoutCutLines = <T>(value: T): T => {
  if (typeof value !== "object" || value === null) return value;
  let next: Record<string, unknown> | undefined;
  for (const key of CUT_KEYS) {
    const text = (value as Record<string, unknown>)[key];
    if (typeof text !== "string" || text.length < PAGE_TEXT_CUT) continue;
    next ??= { ...(value as Record<string, unknown>) };
    next[key] = text.slice(0, Math.max(0, text.lastIndexOf("\n")));
  }
  return (next ?? value) as T;
};

/**
 * A tool's result, de-identified. When it cannot be checked the agent gets a note that says so
 * and never the result: for an action, the note says the action did run.
 */
export const guardResult = Effect.fn("PreviewToolkit.guardResult")(function* <T>(
  guard: PreviewGuard,
  operation: PreviewAutomationOperation,
  value: T,
  url: string | null | undefined,
  /** True for what a page's own script returned: see `BrowserDeidentifier.result`. */
  free = false,
) {
  return yield* Effect.tryPromise({
    try: () =>
      guard.tools.result(withoutCutLines(value), {
        mode: guard.mode,
        what: `tool result: preview ${operation}`,
        site: siteOf(url),
        free,
      }),
    catch: (cause) =>
      refuse(
        `${cause instanceof Error ? cause.message : "DoeDesk withheld this browser result: it could not be checked for personal data."}${
          operation === "status" || operation === "snapshot" || operation === "waitFor"
            ? ""
            : ` The ${operation} itself was carried out.`
        }`,
      ),
  });
});

/**
 * A failure's own words can quote the page: Playwright's log names the element it found. They are
 * de-identified like a result, and left out when that cannot be done.
 */
export const guardFailure = Effect.fn("PreviewToolkit.guardFailure")(function* (
  guard: PreviewGuard,
  operation: PreviewAutomationOperation,
  failure: PreviewAutomationError,
) {
  if (!("reason" in failure) || typeof failure.reason !== "string") return failure;
  // An enum the server wrote, not text from the page.
  if (failure._tag === "PreviewAutomationControlInterruptedError") return failure;
  const reason = yield* Effect.promise(() =>
    guard.tools
      .result(failure.reason, {
        mode: guard.mode,
        what: `tool failure: preview ${operation}`,
      })
      .then(
        (checked) => checked.value,
        () => "The browser's own message was withheld: it could not be checked for personal data.",
      ),
  );
  return Object.assign(Object.create(Object.getPrototypeOf(failure)), failure, {
    reason,
  }) as typeof failure;
});

/** The note a result carries when something in it was replaced. */
export const noteFor = (guard: PreviewGuard, replaced: number): string | undefined =>
  replaced === 0 ? undefined : BROWSER_NOTES[guard.mode];
