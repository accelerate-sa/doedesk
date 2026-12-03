import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import type * as ClaudeInstallation from "../ClaudeInstallation.ts";

/** An unset or default `binaryPath` leaves the choice of Claude Code to DoeDesk. */
export const isDefaultClaudeBinaryPath = (binaryPath: string): boolean => {
  const trimmed = binaryPath.trim();
  return trimmed === "" || trimmed === "claude";
};

/**
 * Which Claude Code an instance runs, asked each time one starts so an install, update or
 * removal applies without rebuilding the instance.
 */
export interface ClaudeBinary {
  /** False for a custom `binaryPath`, which DoeDesk never replaces or installs over. */
  readonly canManage: boolean;
  /** The managed install, when it is the one in use. */
  readonly managed: Effect.Effect<Option.Option<ClaudeInstallation.ClaudeExecutable>>;
  /** A custom path as configured; else the managed install; else `claude` on PATH. */
  readonly resolve: Effect.Effect<string>;
  /** `resolve`, keeping a managed install in place until the scope closes. */
  readonly acquire: Effect.Effect<string, never, Scope.Scope>;
}

export function makeClaudeBinary(
  binaryPath: string,
  installation: Pick<ClaudeInstallation.ClaudeInstallation["Service"], "resolve" | "acquire">,
): ClaudeBinary {
  if (!isDefaultClaudeBinaryPath(binaryPath)) {
    return {
      canManage: false,
      managed: Effect.succeedNone,
      resolve: Effect.succeed(binaryPath),
      acquire: Effect.succeed(binaryPath),
    };
  }
  const pathOf = Option.match({
    onNone: () => "claude",
    onSome: (executable: ClaudeInstallation.ClaudeExecutable) => executable.executablePath,
  });
  const managed = installation.resolve().pipe(Effect.option);
  return {
    canManage: true,
    managed,
    resolve: managed.pipe(Effect.map(pathOf)),
    acquire: installation.acquire().pipe(Effect.option, Effect.map(pathOf)),
  };
}
