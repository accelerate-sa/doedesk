import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

// DoeDesk releases are distributed directly, not through the npm package named t3.
// Report no npm match so clients never suggest replacing DoeDesk with a different product.
export const layer = Layer.succeed(NpmRelease, {
  get: Effect.fn("NpmRelease.get")((input) =>
    decodeInput(input).pipe(
      Effect.mapError(
        // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field
        () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
      ),
      Effect.as(null),
    ),
  ),
});
