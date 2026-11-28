import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import { confinedSpawn, providerConfinement, setConfinementSource } from "./confinement.ts";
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
        confine: () => Promise.reject(new Error("This agent cannot be kept inside the copy.")),
      });
      const refused = yield* confinedSpawn(COPY.work, SPAWN).pipe(Effect.scoped, Effect.flip);
      assert.strictEqual(refused._tag, "ConfinementRefusedError");
      assert.strictEqual(refused.message, "This agent cannot be kept inside the copy.");
      assert.deepStrictEqual(providerConfinement("tool"), {
        confinable: false,
        reason: "noDescription",
      });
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
});
