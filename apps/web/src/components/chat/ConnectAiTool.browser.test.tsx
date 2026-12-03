import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown,
  config: null as unknown,
  canManage: true,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
    },
  };
});
vi.mock(import("../../state/managedPolicy"), async (original) => ({
  ...(await original()),
  useManagedPolicy: () => undefined,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canManage,
}));
// The card has its own test; here only which instance it is shown for matters.
vi.mock(import("../settings/ClaudeSetupSection"), () => ({
  ClaudeSetupSection: ({ provider }: { provider: ServerProvider | undefined }) => (
    <p data-testid="claude-card">{provider?.installed ? "installed" : "missing"}</p>
  ),
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ConnectAiToolActions } from "./ConnectAiTool";

const environmentId = EnvironmentId.make("primary");
const claude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: false,
  version: null,
  status: "error",
  auth: { status: "unknown" },
  checkedAt: "2026-12-02T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  setup: { canAuthenticate: true, canInstall: true },
};

const actions = () => (
  <RegistryContext.Provider value={appAtomRegistry}>
    <ConnectAiToolActions environmentId={environmentId} />
  </RegistryContext.Provider>
);

function setup(providers: ReadonlyArray<ServerProvider>) {
  state.canManage = true;
  state.providers = Atom.make(providers).pipe(Atom.keepAlive);
  state.config = Atom.make({
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  }).pipe(Atom.keepAlive);
}

it("sets Claude up from the chat and keeps its card open between the install and the sign-in", async () => {
  setup([claude]);
  await using screen = await render(actions());

  await userEvent.click(screen.getByRole("button", { name: "Set up Claude" }));
  await expect.element(screen.getByTestId("claude-card")).toHaveTextContent("missing");
  // Installed but not checked yet: no longer an install or a sign-in by the row's rule.
  await act(async () =>
    appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
      { ...claude, installed: true },
    ]),
  );
  await expect.element(screen.getByTestId("claude-card")).toHaveTextContent("installed");
});

it("offers only Settings when Claude cannot be set up from here", async () => {
  // A server that predates in-app setup, and a connection that may not manage AI tools.
  setup([{ ...claude, setup: undefined }]);
  await using older = await render(actions());
  await expect.element(older.getByRole("link", { name: "Open Settings" })).toBeVisible();
  expect(older.container.textContent).not.toContain("Set up Claude");

  setup([claude]);
  state.canManage = false;
  await using limited = await render(actions());
  await expect.element(limited.getByRole("link", { name: "Open Settings" })).toBeVisible();
  expect(limited.container.textContent).not.toContain("Set up Claude");
});
