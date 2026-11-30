import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { CONFINEMENT_START_FAILURE } from "./failure.ts";
import { type WorkingCopy, workingCopyAt } from "./workingCopy.ts";

/**
 * Whether a provider's program can be kept inside a chat's de-identified copy on this computer,
 * and the start of one that can. The privacy service sets the source; a provider asks where it
 * starts its program. Until a source is set no provider can be confined.
 */
export type ProviderConfinementReason =
  /** The app has no description of what this program needs. */
  | "noDescription"
  /** Described, and never run for real on this operating system. */
  | "notProven"
  /** No sandbox is built for this operating system. */
  | "operatingSystem"
  /** The operating system's sandbox program is missing. */
  | "sandboxMissing"
  /** The operating system forbids the sandbox, as stock Ubuntu 24.04 does by AppArmor. */
  | "sandboxBlocked"
  /**
   * The program's sign-in is kept where a confined program cannot reach it. Signing in again in
   * the app keeps it where one can.
   */
  | "signInUnreachable";

export type ProviderConfinement =
  | { readonly confinable: true }
  | { readonly confinable: false; readonly reason: ProviderConfinementReason };

export interface SpawnToConfine {
  /** The provider's driver, which names the program's description. */
  readonly driver: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The environment the program would get with no confinement. */
  readonly env: NodeJS.ProcessEnv | undefined;
  /** Ports the program opens that the app calls. */
  readonly listenPorts?: ReadonlyArray<number>;
  /**
   * The app's own MCP server on this computer, for a sandbox that leaves the program no way to
   * call this computer: the answer then names a relay to give the program in its place.
   */
  readonly mcp?:
    | { readonly endpoint: string; readonly headers: Readonly<Record<string, string>> }
    | undefined;
}

export interface ConfinedSpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The whole environment of the program. */
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  /** The app's MCP server as the program reaches it from inside: a command that relays to it. */
  readonly mcpServer?: { readonly command: string; readonly args: ReadonlyArray<string> };
  /**
   * Of variables the program's start adds after this answer, those the program is to be given.
   * Set where the sandbox starts the program with an environment of its own making.
   */
  readonly inherited?: (
    environment: Readonly<Record<string, string | undefined>>,
  ) => Readonly<Record<string, string>>;
  /**
   * Before each turn: the program holds a sign-in that lasts, renewed outside when the tool would
   * renew it. Rejects with the sandbox's refusal, in words for the person.
   */
  readonly signIn?: () => Promise<void>;
  readonly close: () => Promise<void>;
}

/** The program is not started: in a copy it runs confined or not at all. */
export class ConfinementRefusedError extends Schema.TaggedError<ConfinementRefusedError>()(
  "ConfinementRefusedError",
  { driver: Schema.String, detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

interface ConfinementSource {
  readonly of: (driver: string) => ProviderConfinement;
  readonly confine: (copy: WorkingCopy, spawn: SpawnToConfine) => Promise<ConfinedSpawn>;
  /** Linux: `PATH` with the bubblewrap the app carries, for Codex's own sandbox outside a copy. */
  readonly sandboxPath?: (path: string | undefined) => string | undefined;
}

let source: ConfinementSource = {
  of: () => ({ confinable: false, reason: "noDescription" }),
  confine: () => Promise.reject(new Error("Confinement is not set up.")),
};

export const setConfinementSource = (next: ConfinementSource): void => {
  source = next;
};

/**
 * `PATH` for Codex outside a copy, whose own sandbox looks bubblewrap up there on Linux (an
 * Unmasked chat, and text generation in an empty folder). Unchanged where the app carries none.
 */
export const sandboxPath = (path: string | undefined): string | undefined =>
  source.sandboxPath?.(path) ?? path;

/** By provider instance: false while the program's sign-in is where a confined one cannot reach. */
const signInChecks = new Map<string, () => boolean>();

/**
 * Set by a provider whose sign-in may be kept where a confined program cannot reach it, such as
 * the Keychain. Returns the function that removes the check.
 */
export const setConfinedSignInCheck = (instanceId: string, reachable: () => boolean) => {
  signInChecks.set(instanceId, reachable);
  return () => {
    if (signInChecks.get(instanceId) === reachable) signInChecks.delete(instanceId);
  };
};

/** Whether this provider's program can be confined on this computer, and why not. */
export const providerConfinement = (
  driver: string,
  /** The instance, whose sign-in may be out of a confined program's reach. */
  instanceId?: string,
): ProviderConfinement => {
  const answer = source.of(driver);
  if (!answer.confinable || instanceId === undefined) return answer;
  return signInChecks.get(instanceId)?.() === false
    ? { confinable: false, reason: "signInUnreachable" }
    : answer;
};

const refused = (driver: string, cause: unknown) =>
  new ConfinementRefusedError({
    driver,
    // Only the sandbox's own refusals are written for a person; other errors can name paths.
    detail:
      cause instanceof Error && cause.name === "SandboxUnavailableError"
        ? cause.message
        : CONFINEMENT_START_FAILURE,
    cause,
  });

/** The sign-in keepers of the confined programs running now, by their copy's folder. */
const signIns = new Map<
  string,
  { readonly driver: string; readonly ensure: () => Promise<void> }
>();

/**
 * Before a turn in a copy: the confined program holds a sign-in that lasts, or the turn is
 * refused in plain words. Nothing to do in a person's own folder.
 */
export const ensureConfinedSignIn = (
  cwd: string | null | undefined,
): Effect.Effect<void, ConfinementRefusedError> => {
  const kept = signIns.get(workingCopyAt(cwd)?.work ?? "");
  if (kept === undefined) return Effect.void;
  return Effect.tryPromise({ try: kept.ensure, catch: (cause) => refused(kept.driver, cause) });
};

/**
 * For the place a provider starts its program. In a person's own folder the answer is undefined
 * and the program starts as it always did. In a chat's copy it is the command that starts the
 * program confined, released with the scope, or a refusal: nothing starts unconfined there.
 */
export const confinedSpawn = (
  cwd: string | null | undefined,
  spawn: SpawnToConfine,
): Effect.Effect<ConfinedSpawn | undefined, ConfinementRefusedError, Scope.Scope> => {
  const copy = workingCopyAt(cwd);
  if (copy === undefined) return Effect.undefined;
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const confined = await source.confine(copy, spawn);
        if (confined.signIn !== undefined) {
          signIns.set(copy.work, { driver: spawn.driver, ensure: confined.signIn });
        }
        return confined;
      },
      catch: (cause) => refused(spawn.driver, cause),
    }),
    (confined) =>
      Effect.promise(() => {
        if (signIns.get(copy.work)?.ensure === confined.signIn) signIns.delete(copy.work);
        return confined.close();
      }),
  );
};
