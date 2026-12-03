import { RelayApi } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as RelayConfiguration from "../Config.ts";
import * as AccountDeletion from "./AccountDeletion.ts";
import * as AccountExport from "./AccountExport.ts";

export const layerApi = HttpApiBuilder.group(
  RelayApi,
  "accountAdmin",
  Effect.fnUntraced(function* (handlers) {
    const config = yield* RelayConfiguration.RelayConfiguration;
    const deletions = yield* AccountDeletion.AccountDeletion;
    const exports = yield* AccountExport.AccountExport;
    return handlers
      .handleRaw("deleteAccount", ({ request }) =>
        AccountDeletion.handleAccountDeletionRequest(request).pipe(
          Effect.provideService(RelayConfiguration.RelayConfiguration, config),
          Effect.provideService(AccountDeletion.AccountDeletion, deletions),
        ),
      )
      .handleRaw("exportAccount", ({ request }) =>
        AccountExport.handleAccountExportRequest(request).pipe(
          Effect.provideService(RelayConfiguration.RelayConfiguration, config),
          Effect.provideService(AccountExport.AccountExport, exports),
        ),
      );
  }),
);
