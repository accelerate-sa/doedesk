import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const setup = vi.hoisted(() => ({
  auth: null as ProviderAuthState | null,
  installation: null as ProviderInstallState | null,
  httpBaseUrl: "http://127.0.0.1:3773" as string | null,
  startAuth: vi.fn(),
  respondAuth: vi.fn(),
  cancelAuth: vi.fn(),
  logoutAuth: vi.fn(),
  startInstall: vi.fn(),
  cancelInstall: vi.fn(),
  removeInstall: vi.fn(),
  refreshProviders: vi.fn(),
  openExternal: vi.fn(),
}));
const queryListeners = vi.hoisted(() => new Set<() => void>());

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providerAuthState: (() => "auth") as never,
      providerInstallState: (() => "installation") as never,
      startProviderAuth: setup.startAuth as never,
      respondProviderAuth: setup.respondAuth as never,
      cancelProviderAuth: setup.cancelAuth as never,
      logoutProviderAuth: setup.logoutAuth as never,
      startProviderInstall: setup.startInstall as never,
      cancelProviderInstall: setup.cancelInstall as never,
      removeProviderInstallation: setup.removeInstall as never,
      refreshProviders: setup.refreshProviders as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../../state/query"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    queryListeners.add(listener);
    return () => queryListeners.delete(listener);
  };
  return {
    ...(await original()),
    useEnvironmentQuery: ((atom: string) => ({
      data: useSyncExternalStore(subscribe, () =>
        atom === "auth" ? setup.auth : setup.installation,
      ),
      error: null,
      isPending: false,
      refresh: vi.fn(),
    })) as never,
  };
});
// The card waits on the same two states the queries show, so the stand-in reads them too.
vi.mock(import("../../state/waitForQuerySettled"), () => ({
  waitForQuerySettled: ((input: {
    atom: string;
    settle: (value: unknown) => unknown;
    signal: AbortSignal;
  }) =>
    new Promise((resolve) => {
      const finish = (value: unknown) => {
        queryListeners.delete(check);
        resolve(value);
      };
      const check = () => {
        const settled = input.settle(input.atom === "auth" ? setup.auth : setup.installation);
        if (settled !== undefined) finish(settled);
      };
      input.signal.addEventListener("abort", () => finish(undefined));
      queryListeners.add(check);
      check();
    })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => setup.httpBaseUrl,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ shell: { openExternal: setup.openExternal } }) as never,
}));

import { ClaudeSetupSection } from "./ClaudeSetupSection";

const environmentId = EnvironmentId.make("primary");
const instanceId = ProviderInstanceId.make("claudeAgent");
const missing: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  displayName: "Claude",
  installed: false,
  enabled: true,
  version: null,
  status: "error",
  auth: { status: "unknown" },
  checkedAt: "2026-12-02T00:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
  setup: { canAuthenticate: true, canInstall: true },
};
const signedOut: ServerProvider = {
  ...missing,
  installed: true,
  auth: { status: "unauthenticated" },
};
const signInUrl = "https://claude.ai/oauth/authorize?state=test-only";
// The page that returns to Claude's own listener, so it asks for no code.
const selfFinishingUrl =
  "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53236%2Fcallback&state=test-only";

const idleInstall: ProviderInstallState = {
  driver: missing.driver,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: 60_000_000,
  version: "2.1.0",
  installedVersion: null,
  canRemove: false,
  message: null,
};
const idleAuth: ProviderAuthState = {
  instanceId,
  phase: "idle",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: null,
  methods: [
    { id: "claudeai", name: "Claude subscription", description: null, type: "agent" },
    { id: "console", name: "Anthropic Console", description: null, type: "agent" },
  ],
};
const waitingAuth: ProviderAuthState = {
  ...idleAuth,
  phase: "waiting",
  flowId: "flow-1",
  authorizationUrl: signInUrl,
  loopbackAuthorizationUrl: selfFinishingUrl,
  interaction: {
    type: "credentials",
    id: "flow-1",
    fields: [{ name: "code", label: "Code", secret: false }],
  },
};

const success = <A,>(value: A) => ({ _tag: "Success" as const, value });

function resetSetup() {
  vi.clearAllMocks();
  queryListeners.clear();
  setup.auth = idleAuth;
  setup.installation = idleInstall;
  setup.httpBaseUrl = "http://127.0.0.1:3773";
  for (const command of [
    setup.respondAuth,
    setup.cancelAuth,
    setup.logoutAuth,
    setup.cancelInstall,
    setup.removeInstall,
    setup.refreshProviders,
  ]) {
    command.mockReset().mockResolvedValue(success(undefined));
  }
  setup.startInstall.mockReset().mockImplementation(async () => {
    setup.installation = {
      ...idleInstall,
      operationId: "install-1",
      phase: "downloading",
      downloadedBytes: 15_000_000,
    };
    return success(setup.installation);
  });
  setup.startAuth.mockReset().mockImplementation(async () => {
    setup.auth = { ...idleAuth, phase: "starting", flowId: "flow-1" };
    return success(setup.auth);
  });
  setup.openExternal.mockReset().mockResolvedValue(undefined);
}

const publish = (next: { auth?: ProviderAuthState; installation?: ProviderInstallState }) =>
  act(async () => {
    if (next.auth) setup.auth = next.auth;
    if (next.installation) setup.installation = next.installation;
    for (const listener of queryListeners) listener();
  });

const card = (provider: ServerProvider) => (
  <ClaudeSetupSection
    presentation="onboarding"
    environmentId={environmentId}
    instanceId={instanceId}
    provider={provider}
    enabled
  />
);

describe("Claude setup card", () => {
  it("installs Claude, then signs in through the browser, with one click and no terminal", async () => {
    resetSetup();
    await using screen = await render(card(missing));

    await userEvent.click(screen.getByRole("button", { name: "Set up Claude" }));
    await expect.element(screen.getByText("Downloading 15.0 MB of 60.0 MB.")).toBeVisible();
    await expect.element(screen.getByRole("progressbar")).toBeVisible();
    expect(setup.startAuth).not.toHaveBeenCalled();

    await publish({
      installation: {
        ...idleInstall,
        operationId: "install-1",
        phase: "succeeded",
        installedVersion: "2.1.0",
      },
    });
    await vi.waitFor(() =>
      expect(setup.startAuth).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        input: { instanceId, methodId: "claudeai" },
      }),
    );
    expect(setup.openExternal).not.toHaveBeenCalled();

    await publish({ auth: waitingAuth });
    // On the computer that runs Claude, the page that needs no code opens.
    await vi.waitFor(() =>
      expect(setup.openExternal).toHaveBeenCalledExactlyOnceWith(selfFinishingUrl),
    );
    await expect.element(screen.getByText("Finish signing in in your browser.")).toBeVisible();
    // The same flow reported again must not open a second tab.
    await publish({ auth: { ...waitingAuth } });
    expect(setup.openExternal).toHaveBeenCalledOnce();

    // No code is asked for until the person asks to use one, which opens the page that shows it.
    expect(screen.container.querySelector("input")).toBeNull();
    expect(screen.container.querySelector("[data-thread-terminal-drawer], .xterm")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sign in with a code instead" }));
    expect(setup.openExternal).toHaveBeenLastCalledWith(signInUrl);
    await expect
      .element(screen.getByText("Open the sign-in page, then paste the code it shows here."))
      .toBeVisible();
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Code from the sign-in page" }),
      "abc",
    );
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(setup.respondAuth).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        instanceId,
        flowId: "flow-1",
        interactionId: "flow-1",
        response: { type: "credentials", values: { code: "abc" } },
      },
    });
  });

  it("does not sign in after an install the person cancelled", async () => {
    resetSetup();
    await using screen = await render(card(missing));

    await userEvent.click(screen.getByRole("button", { name: "Set up Claude" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(setup.cancelInstall).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { instanceId, operationId: "install-1" },
    });
    // The download had already landed when the cancel arrived.
    await publish({
      installation: {
        ...idleInstall,
        operationId: "install-1",
        phase: "succeeded",
        installedVersion: "2.1.0",
      },
    });
    await expect.element(screen.getByRole("button", { name: "Sign in with Claude" })).toBeVisible();
    expect(setup.startAuth).not.toHaveBeenCalled();
  });

  it("from another computer, leaves the page for the person to open and asks for its code", async () => {
    resetSetup();
    setup.httpBaseUrl = "https://office.example.test";
    await using screen = await render(card(signedOut));

    await userEvent.click(screen.getByRole("button", { name: "Sign in with Claude" }));
    await publish({ auth: waitingAuth });
    // The code is the only way here, so its box is there at once and nothing hides it.
    await expect
      .element(screen.getByRole("textbox", { name: "Code from the sign-in page" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Sign in with a code instead" }))
      .not.toBeInTheDocument();
    expect(setup.openExternal).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Open sign-in page" }));
    expect(setup.openExternal).toHaveBeenCalledExactlyOnceWith(signInUrl);
  });

  it("asks for the code at once when Claude gave no page that finishes by itself", async () => {
    resetSetup();
    await using screen = await render(card(signedOut));

    await userEvent.click(screen.getByRole("button", { name: "Sign in with Claude" }));
    await publish({ auth: { ...waitingAuth, loopbackAuthorizationUrl: null } });
    await vi.waitFor(() => expect(setup.openExternal).toHaveBeenCalledExactlyOnceWith(signInUrl));
    await expect
      .element(screen.getByRole("textbox", { name: "Code from the sign-in page" }))
      .toBeVisible();
  });
});
