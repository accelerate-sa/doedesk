import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import {
  confinedSpawn,
  providerConfinement,
  setConfinedSignInCheck,
  setConfinementSource,
} from "./confinement.ts";
import { CONFINEMENT_START_FAILURE } from "./failure.ts";
import { setWorkingCopyLookup } from "./workingCopy.ts";

const COPY = {
  work: "/Users/Shared/DoeDesk/a1/work",
  temp: "/Users/Shared/DoeDesk/a1/t",
  real: "/Users/person/case",
  mode: "masked" as const,
  threadId: "thread-1",
};
const SPAWN = { driver: "tool", command: "tool", args: ["acp"], env: {} };

const inCopies = () =>
  setWorkingCopyLookup({
    byFolder: (cwd) => (cwd === COPY.work ? COPY : undefined),
    byThread: () => undefined,
  });

describe("a provider's program in a chat's copy", () => {
  it.effect("starts as it always did in a person's own folder", () =>
    Effect.gen(function* () {
      inCopies();
      setConfinementSource({
        of: () => ({ confinable: false, reason: "noDescription" }),
        confine: () => Promise.reject(new Error("never asked")),
      });
      assert.isUndefined(yield* confinedSpawn("/Users/person/case", SPAWN).pipe(Effect.scoped));
      assert.isUndefined(yield* confinedSpawn(null, SPAWN).pipe(Effect.scoped));
    }),
  );

  it.effect("is refused in a copy when it cannot be confined: nothing starts unconfined", () =>
    Effect.gen(function* () {
      inCopies();
      setConfinementSource({
        of: () => ({ confinable: false, reason: "noDescription" }),
        confine: () =>
          Promise.reject(
            Object.assign(new Error("This AI tool cannot be kept inside the copy."), {
              name: "SandboxUnavailableError",
            }),
          ),
      });
      const refused = yield* confinedSpawn(COPY.work, SPAWN).pipe(Effect.scoped, Effect.flip);
      assert.strictEqual(refused._tag, "ConfinementRefusedError");
      assert.strictEqual(refused.message, "This AI tool cannot be kept inside the copy.");
      assert.deepStrictEqual(providerConfinement("tool"), {
        confinable: false,
        reason: "noDescription",
      });
    }),
  );

  it.effect("says any other failure to start the sandbox in one plain sentence", () =>
    Effect.gen(function* () {
      inCopies();
      setConfinementSource({
        of: () => ({ confinable: true }),
        confine: () => Promise.reject(new Error("EACCES: C:\\DoeDesk-1\\tools\\confine.exe")),
      });
      const refused = yield* confinedSpawn(COPY.work, SPAWN).pipe(Effect.scoped, Effect.flip);
      assert.strictEqual(refused.message, CONFINEMENT_START_FAILURE);
    }),
  );

  it.effect("gets the confined command in a copy, released when the program's scope closes", () =>
    Effect.gen(function* () {
      inCopies();
      let closed = 0;
      const asked: Array<string> = [];
      setConfinementSource({
        of: () => ({ confinable: true }),
        confine: (copy, spawn) => {
          asked.push(`${copy.work} ${spawn.driver} ${spawn.command}`);
          return Promise.resolve({
            command: "/usr/bin/sandbox-exec",
            args: ["-p", "profile", spawn.command, ...spawn.args],
            env: { HOME: "/Users/Shared/DoeDesk/a1/h" },
            cwd: copy.work,
            close: () => Promise.resolve(void (closed += 1)),
          });
        },
      });
      const scope = yield* Scope.make();
      const confined = yield* confinedSpawn(COPY.work, SPAWN).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      assert.deepStrictEqual(asked, [`${COPY.work} tool tool`]);
      assert.strictEqual(confined?.command, "/usr/bin/sandbox-exec");
      assert.strictEqual(confined?.cwd, COPY.work);
      assert.strictEqual(closed, 0);
      yield* Scope.close(scope, Exit.void);
      assert.strictEqual(closed, 1);
    }),
  );

  it("says the sign-in cannot be reached for an instance whose sign-in a confined program cannot read", () => {
    setConfinementSource({
      of: (driver) =>
        driver === "unproven" ? { confinable: false, reason: "notProven" } : { confinable: true },
      confine: () => Promise.reject(new Error("never asked")),
    });
    let inFile = false;
    const remove = setConfinedSignInCheck("gemini-work", () => inFile);
    // Signed in where only the Keychain holds it: refused with the reason the chat words.
    assert.deepStrictEqual(providerConfinement("antigravity", "gemini-work"), {
      confinable: false,
      reason: "signInUnreachable",
    });
    // Another instance of the same driver, and the answer for the driver alone, are unchanged.
    assert.deepStrictEqual(providerConfinement("antigravity", "gemini-home"), { confinable: true });
    assert.deepStrictEqual(providerConfinement("antigravity"), { confinable: true });
    // Signed in again, into the profile's file: the same instance can be confined.
    inFile = true;
    assert.deepStrictEqual(providerConfinement("antigravity", "gemini-work"), { confinable: true });
    // The program's own reason comes first: a sign-in does not make an unproven program confinable.
    inFile = false;
    const removeOther = setConfinedSignInCheck("unproven-1", () => false);
    assert.deepStrictEqual(providerConfinement("unproven", "unproven-1"), {
      confinable: false,
      reason: "notProven",
    });
    // A rebuilt instance's check is not removed by its predecessor's release.
    const rebuilt = setConfinedSignInCheck("gemini-work", () => true);
    remove();
    assert.deepStrictEqual(providerConfinement("antigravity", "gemini-work"), { confinable: true });
    rebuilt();
    removeOther();
    assert.deepStrictEqual(providerConfinement("antigravity", "gemini-work"), { confinable: true });
  });
});
