import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import * as ClaudeInstallation from "../ClaudeInstallation.ts";
import { makeClaudeBinary } from "./ClaudeBinary.ts";

const managedExecutable: ClaudeInstallation.ClaudeExecutable = {
  executablePath: "/base/tools/claude/2.1.334/claude",
  version: "2.1.334",
  managedVersionDirectory: "/base/tools/claude/2.1.334",
};

const makeInstallation = () => {
  const control = { installed: true, leases: 0, resolves: 0 };
  const resolve = () =>
    Effect.suspend(() => {
      control.resolves++;
      return control.installed
        ? Effect.succeed(managedExecutable)
        : Effect.fail(
            new ClaudeInstallation.ClaudeInstallationError({
              operation: "resolve",
              detail: "Claude Code is not installed in DoeDesk. Install it to continue.",
            }),
          );
    });
  return {
    control,
    installation: {
      resolve,
      acquire: () =>
        Effect.acquireRelease(
          resolve().pipe(Effect.tap(() => Effect.sync(() => control.leases++))),
          () => Effect.sync(() => control.leases--),
        ),
    },
  };
};

it.effect.each(["", "claude", "  claude "])(
  "runs the managed install for the default binaryPath %j, and PATH once it is removed",
  (binaryPath) =>
    Effect.gen(function* () {
      const { control, installation } = makeInstallation();
      const binary = makeClaudeBinary(binaryPath, installation);
      expect(binary.canManage).toBe(true);
      expect(yield* binary.resolve).toBe(managedExecutable.executablePath);
      expect(Option.getOrNull(yield* binary.managed)).toEqual(managedExecutable);

      const scope = yield* Scope.make();
      expect(yield* binary.acquire.pipe(Effect.provideService(Scope.Scope, scope))).toBe(
        managedExecutable.executablePath,
      );
      expect(control.leases).toBe(1);
      yield* Scope.close(scope, Exit.void);
      expect(control.leases).toBe(0);

      // Asked again each time, so removing the install needs no new provider instance.
      control.installed = false;
      expect(yield* binary.resolve).toBe("claude");
      expect(yield* binary.acquire.pipe(Effect.scoped)).toBe("claude");
      expect(Option.isNone(yield* binary.managed)).toBe(true);
    }),
);

it.effect("never replaces a custom binaryPath with the managed install", () =>
  Effect.gen(function* () {
    const { control, installation } = makeInstallation();
    const binary = makeClaudeBinary("/opt/claude/bin/claude", installation);
    expect(binary.canManage).toBe(false);
    expect(yield* binary.resolve).toBe("/opt/claude/bin/claude");
    expect(yield* binary.acquire.pipe(Effect.scoped)).toBe("/opt/claude/bin/claude");
    expect(Option.isNone(yield* binary.managed)).toBe(true);
    expect(control).toEqual({ installed: true, leases: 0, resolves: 0 });
  }),
);
