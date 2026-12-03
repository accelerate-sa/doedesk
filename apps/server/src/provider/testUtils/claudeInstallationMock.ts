import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ClaudeInstallation from "../ClaudeInstallation.ts";

const notInstalled = () =>
  Effect.fail(
    new ClaudeInstallation.ClaudeInstallationError({
      operation: "resolve",
      detail: "Claude Code is not installed in DoeDesk. Install it to continue.",
    }),
  );

/** No managed Claude Code, so a default `binaryPath` runs `claude` from PATH. */
export const layerNotInstalled = Layer.mock(ClaudeInstallation.ClaudeInstallation)({
  managedDirectory: "unused-managed-claude",
  resolve: notInstalled,
  acquire: notInstalled,
});
