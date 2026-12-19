import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as NpmRelease from "./npmRelease.ts";

it.effect("does not advertise upstream npm releases as DoeDesk updates", () =>
  Effect.gen(function* () {
    const releases = yield* NpmRelease.NpmRelease;
    for (const spec of ["latest", "nightly", "0.1.17"]) {
      expect(yield* releases.get({ spec })).toBeNull();
    }
  }).pipe(Effect.provide(NpmRelease.layer)),
);
