import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { UsageDataConsent } from "./UsageDataConsent.ts";

const unexpectedChoice = () => Effect.die("This test has no consent UI");

export const usageDataOff = Layer.succeed(UsageDataConsent, {
  status: unexpectedChoice(),
  sending: Effect.succeedNone,
  decide: unexpectedChoice,
  choose: unexpectedChoice,
  noticeShown: unexpectedChoice,
  reported: Effect.void,
});
