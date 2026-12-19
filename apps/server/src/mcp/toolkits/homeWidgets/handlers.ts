import { OrchestratorMcpFailure, type HomeWidgetError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HomeWidgets from "../../../homeWidgets.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { loadCaller, privacyReach } from "../../threadAccess.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { HomeWidgetToolkit } from "./tools.ts";

const PLACEMENT =
  "Saved. On their phone, the user long-presses the Home Screen, adds the DoeDesk widget, and picks this one by title. It updates when the DoeDesk app syncs.";

const toFailure = (error: HomeWidgetError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const linkedCallers = { refused: "change this environment's Home Screen widgets" } as const;

// Widgets belong to the computer, not a chat. Their text and actions can refer to any chat.
const accessibleWidgets = Effect.gen(function* () {
  const { caller } = yield* loadCaller();
  if ((yield* privacyReach(caller)).mode !== "unmasked") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Home Screen widgets are shared across chats. Open an Unmasked chat to manage them.",
    });
  }
  return yield* HomeWidgets.HomeWidgetService;
});
export const layer = McpToolAccess.toLayer(HomeWidgetToolkit, {
  t3_widget_set: McpToolAccess.writes(
    ({ id, title, elements }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const widgets = yield* accessibleWidgets;
        const widget = yield* widgets
          .set({ id, content: { title, elements }, threadId: scope.thread?.threadId })
          .pipe(Effect.mapError(toFailure));
        return { widget, placement: PLACEMENT };
      }),
    { linkedCallers },
  ),
  t3_widget_list: McpToolAccess.reads(() =>
    accessibleWidgets.pipe(
      Effect.flatMap((widgets) => widgets.list().pipe(Effect.mapError(toFailure))),
    ),
  ),
  t3_widget_delete: McpToolAccess.writes(
    ({ id }) =>
      accessibleWidgets.pipe(
        Effect.flatMap((widgets) => widgets.delete(id).pipe(Effect.mapError(toFailure))),
      ),
    { linkedCallers },
  ),
});
