import type { OrchestrationV2TurnItem, ServerProvider } from "@t3tools/contracts";
import { EnvironmentId, ProviderInstanceId, RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { HandoffRow, V2LifecycleRow } from "./V2LifecycleRow";

const environmentId = EnvironmentId.make("environment-here");
const claude = ProviderInstanceId.make("claudeAgent");
const fable = { instanceId: claude, model: "claude-fable-5-2" };
const providers = [
  {
    instanceId: claude,
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    models: [{ slug: "claude-fable-5-2", name: "Fable 5.2", capabilities: {} }],
  },
] as never as ReadonlyArray<ServerProvider>;

const handoff = (fields: Record<string, unknown>) =>
  ({
    type: "handoff",
    id: "item-1",
    runId: RunId.make("run-2"),
    status: "completed",
    fromProviderInstanceIds: [claude],
    fromModelSelections: [fable],
    toProviderInstanceId: claude,
    toModel: fable.model,
    ...fields,
  }) as never as OrchestrationV2TurnItem;

it("says a change of privacy mode in one quiet line, with no model named", async () => {
  await using screen = await render(
    <V2LifecycleRow
      item={handoff({ reason: "privacy_mode" })}
      environmentId={environmentId}
      runs={[]}
      onOpenThread={() => {}}
    />,
    { router: false }, // no routes involved
  );
  await expect
    .element(screen.getByText("Privacy mode changed: context carried over"))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Fable");
  expect(screen.container.textContent).not.toContain("Context handoff");
});

it("never names one model on both sides of a handoff", async () => {
  // A server that does not say why: the same model starts over with its context.
  await using screen = await render(
    <HandoffRow
      environmentId={environmentId}
      endpoints={{ from: [fable], to: fable }}
      providers={providers}
    />,
    { router: false }, // no routes involved
  );
  await expect.element(screen.getByText("Context carried over")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Fable");

  // Two different models are still named, each once.
  await screen.rerender(
    <HandoffRow
      environmentId={environmentId}
      endpoints={{ from: [{ instanceId: claude, model: "claude-opus-5-5" }], to: fable }}
      providers={providers}
    />,
  );
  await expect.element(screen.getByText("Context handoff")).toBeVisible();
  expect(screen.container.textContent?.match(/Fable 5\.2/g)?.length).toBe(1);
});
