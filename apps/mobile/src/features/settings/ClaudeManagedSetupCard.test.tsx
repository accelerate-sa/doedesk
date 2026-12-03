import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Subscriber = (result: AsyncResult.AsyncResult<ProviderInstallState, never>) => void;

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    auth: null as ProviderAuthState | null,
    install: null as ProviderInstallState | null,
    commands: {} as Record<string, ReturnType<typeof vi.fn>>,
    installSubscribers: [] as Subscriber[],
    confirm: vi.fn(),
    openExternalUrl: vi.fn(),
    copyText: vi.fn(),
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  useWindowDimensions: () => ({ fontScale: 1 }),
  TextInput: (props: {
    accessibilityLabel: string;
    value: string;
    editable?: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      disabled={props.editable === false}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@effect/atom-react", async () => {
  const { createContext } = await import("react");
  return {
    RegistryContext: createContext({
      subscribe: (_atom: unknown, subscriber: Subscriber) => {
        mocks.installSubscribers.push(subscriber);
        return () => {
          mocks.installSubscribers = mocks.installSubscribers.filter(
            (entry) => entry !== subscriber,
          );
        };
      },
    }),
  };
});
vi.mock("../../state/server", () => {
  const command = (name: string) => ({ command: name });
  return {
    serverEnvironment: {
      providerAuthState: () => ({ query: "auth" }),
      providerInstallState: () => ({ query: "install" }),
      startProviderAuth: command("startAuth"),
      respondProviderAuth: command("respondAuth"),
      cancelProviderAuth: command("cancelAuth"),
      logoutProviderAuth: command("logoutAuth"),
      startProviderInstall: command("startInstall"),
      cancelProviderInstall: command("cancelInstall"),
      removeProviderInstallation: command("removeInstall"),
      refreshProviders: command("refreshProviders"),
    },
  };
});
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly query: "auth" | "install" }) => ({
    data: mocks[atom.query],
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly command: string }) => mocks.commands[command.command],
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children?: ReactNode;
    accessibilityRole?: string;
  }) => <p role={accessibilityRole}>{children}</p>,
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: (props: {
    label?: string;
    accessibilityLabel?: string;
    variant?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button
      aria-label={props.accessibilityLabel}
      data-variant={props.variant}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm: mocks.confirm }));
vi.mock("../../components/ui/Progress", () => ({
  Progress: (props: { label?: string; value?: number }) => (
    <progress aria-label={props.label} value={props.value} max={1} />
  ),
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: mocks.copyText }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: mocks.openExternalUrl }));
vi.mock("./components/ProviderAccountSummary", () => ({
  ProviderAccountSummary: (props: { name: string; status: string; email?: string }) => (
    <div data-row={props.name}>
      {props.status}
      {props.email ? <span data-email>{props.email}</span> : null}
    </div>
  ),
}));

import { ClaudeManagedSetupCard } from "./ClaudeManagedSetupCard";
import type { SettingsTarget } from "./settings-environment-filter";

const environment = { environmentId: "office-mac", label: "Office Mac" } as SettingsTarget;
const target = { environmentId: "office-mac", input: { instanceId: "claudeAgent" } };

const provider = (overrides: Partial<ServerProvider> = {}) =>
  ({
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    enabled: true,
    installed: false,
    auth: { status: "unknown" },
    setup: { canAuthenticate: true, canInstall: true },
    ...overrides,
  }) as ServerProvider;

const install = (overrides: Partial<ProviderInstallState> = {}) =>
  ({
    driver: "claudeAgent",
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: 240_000_000,
    version: "2.1.335",
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  }) as ProviderInstallState;

const METHODS = [
  { id: "claudeai", name: "Claude subscription", description: null, type: "agent" },
  { id: "console", name: "Anthropic Console (API billing)", description: null, type: "agent" },
];

const auth = (overrides: Partial<ProviderAuthState> = {}) =>
  ({
    instanceId: "claudeAgent",
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    methods: METHODS,
    interaction: null,
    ...overrides,
  }) as ProviderAuthState;

const waitingAuth = () =>
  auth({
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: "https://claude.ai/oauth/authorize?code=true",
    loopbackAuthorizationUrl: "https://claude.ai/oauth/authorize?redirect=localhost",
    interaction: {
      type: "credentials",
      id: "flow-1",
      fields: [{ name: "code", label: "Code from the sign-in page", secret: false }],
    },
  });

let root: Root;
let container: HTMLDivElement;

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => entry.textContent === label || entry.getAttribute("aria-label") === label,
  );
const press = async (label: string) => {
  const found = button(label);
  if (!found) throw new Error(`No "${label}" button in: ${container.textContent}`);
  await act(async () => found.click());
};
const render = (props: Partial<{ provider: ServerProvider; showRuntime: boolean }> = {}) =>
  act(() =>
    root.render(
      <ClaudeManagedSetupCard
        environment={environment}
        provider={props.provider ?? provider()}
        showRuntime={props.showRuntime ?? true}
      />,
    ),
  );

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.auth = auth();
  mocks.install = install();
  mocks.installSubscribers = [];
  mocks.confirm.mockReset();
  mocks.openExternalUrl.mockReset().mockResolvedValue(true);
  mocks.copyText.mockReset().mockResolvedValue(true);
  mocks.commands = Object.fromEntries(
    [
      "startAuth",
      "respondAuth",
      "cancelAuth",
      "logoutAuth",
      "startInstall",
      "cancelInstall",
      "removeInstall",
      "refreshProviders",
    ].map((name) => [name, vi.fn().mockResolvedValue(AsyncResult.success(undefined))]),
  );
});

afterEach(() => {
  act(() => root.unmount());
});

describe("ClaudeManagedSetupCard", () => {
  it("offers the download and both ways to sign in when Claude is not installed", () => {
    render();

    expect(container.querySelector('[data-row="Runtime"]')?.textContent).toBe("240 MB download.");
    expect(container.querySelector('[data-row="Account"]')?.textContent).toBe(
      "DoeDesk downloads Claude to Office Mac (240 MB). Then you sign in here.",
    );
    expect(button("Install Claude")?.disabled).toBe(false);
    expect(button("Set up Claude")?.dataset.variant).toBe("primary");
    expect(button("Use an API account")).toBeDefined();
  });

  it("installs Claude in one tap, then starts the Claude subscription sign-in", async () => {
    const started = install({ phase: "downloading", operationId: "install-1" });
    mocks.commands.startInstall!.mockResolvedValue(AsyncResult.success(started));
    mocks.commands.startAuth!.mockResolvedValue(AsyncResult.success(auth({ flowId: "flow-1" })));
    render();

    await press("Set up Claude");

    expect(mocks.commands.startInstall).toHaveBeenCalledWith(target);
    expect(mocks.commands.startAuth).not.toHaveBeenCalled();

    // The server reports this operation finished; only then does the sign-in begin.
    await act(async () => {
      for (const subscriber of mocks.installSubscribers) {
        subscriber(
          AsyncResult.success(
            install({ phase: "succeeded", operationId: "install-1", installedVersion: "2.1.335" }),
          ),
        );
      }
    });

    expect(mocks.commands.refreshProviders).toHaveBeenCalledWith(target);
    expect(mocks.commands.startAuth).toHaveBeenCalledWith({
      environmentId: "office-mac",
      input: { instanceId: "claudeAgent", methodId: "claudeai" },
    });
  });

  it("does not sign in when the install fails", async () => {
    const started = install({ phase: "downloading", operationId: "install-1" });
    mocks.commands.startInstall!.mockResolvedValue(AsyncResult.success(started));
    render();

    await press("Set up Claude");
    await act(async () => {
      for (const subscriber of mocks.installSubscribers) {
        subscriber(AsyncResult.success(install({ phase: "failed", operationId: "install-1" })));
      }
    });

    expect(mocks.commands.startAuth).not.toHaveBeenCalled();
  });

  it("shows the download's progress and cancels it", async () => {
    mocks.install = install({
      phase: "downloading",
      operationId: "install-1",
      downloadedBytes: 60_000_000,
    });
    render();

    expect(container.querySelector('[data-row="Runtime"]')?.textContent).toBe(
      "Downloading 60.0 MB of 240.0 MB.",
    );
    expect(container.querySelector("progress")?.value).toBe(0.25);
    expect(button("Set up Claude")).toBeUndefined();

    await press("Cancel installation");

    expect(mocks.commands.cancelInstall).toHaveBeenCalledWith({
      environmentId: "office-mac",
      input: { instanceId: "claudeAgent", operationId: "install-1" },
    });
  });

  it("offers the update and removes the downloaded Claude after asking", async () => {
    mocks.install = install({ installedVersion: "2.1.300", canRemove: true });
    render({ provider: provider({ installed: true, auth: { status: "authenticated" } }) });

    expect(container.querySelector('[data-row="Runtime"]')?.textContent).toBe(
      "Update available: v2.1.335.",
    );
    await press("Update Claude");
    expect(mocks.commands.startInstall).toHaveBeenCalledWith(target);

    await press("Remove downloaded runtime");
    expect(mocks.commands.removeInstall).not.toHaveBeenCalled();
    const request = mocks.confirm.mock.calls[0]![0] as {
      destructive: boolean;
      onConfirm: () => void;
    };
    expect(request.destructive).toBe(true);
    await act(async () => request.onConfirm());

    expect(mocks.commands.removeInstall).toHaveBeenCalledWith(target);
  });

  it("shows the sign-in link and the code box at once, with nothing to expand", async () => {
    mocks.auth = waitingAuth();
    render({ provider: provider({ installed: true }) });

    expect(container.querySelector('[data-row="Account"]')?.textContent).toBe(
      "Open the sign-in page, then paste the code it shows here.",
    );
    expect(
      container.querySelector('input[aria-label="Code from the sign-in page"]'),
    ).not.toBeNull();
    expect(button("Continue")?.disabled).toBe(true);

    await press("Open sign-in page");

    // The page that ends in a code: the other one returns to the computer, not to this phone.
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://claude.ai/oauth/authorize?code=true",
      "provider-auth",
    );
  });

  it("sends the pasted code back under the field the server asked for", async () => {
    mocks.auth = waitingAuth();
    render({ provider: provider({ installed: true }) });
    const input = container.querySelector<HTMLInputElement>("input")!;

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "  abc123#state  ",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Continue")?.dataset.variant).toBe("primary");
    await press("Continue");

    expect(mocks.commands.respondAuth).toHaveBeenCalledWith({
      environmentId: "office-mac",
      input: {
        instanceId: "claudeAgent",
        flowId: "flow-1",
        interactionId: "flow-1",
        response: { type: "credentials", values: { code: "abc123#state" } },
      },
    });
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("");
  });

  it("copies the sign-in link for a browser on another device", async () => {
    mocks.auth = waitingAuth();
    render({ provider: provider({ installed: true }) });

    await press("Copy link");

    expect(mocks.copyText).toHaveBeenCalledWith("https://claude.ai/oauth/authorize?code=true", {
      target: "Claude sign-in link",
    });
    expect(button("Link copied")).toBeDefined();
  });

  it("does not open a sign-in link that is not a web address", async () => {
    mocks.auth = { ...waitingAuth(), authorizationUrl: "intent://evil" } as ProviderAuthState;
    render({ provider: provider({ installed: true }) });

    await press("Open sign-in page");

    expect(mocks.openExternalUrl).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "This sign-in link is not a web address, so it was not opened.",
    );
  });

  it("cancels a waiting sign-in", async () => {
    mocks.auth = waitingAuth();
    render({ provider: provider({ installed: true }) });

    await press("Cancel");

    expect(mocks.commands.cancelAuth).toHaveBeenCalledWith({
      environmentId: "office-mac",
      input: { instanceId: "claudeAgent", flowId: "flow-1" },
    });
  });

  it("signs in with an API account when that is chosen", async () => {
    render({ provider: provider({ installed: true }) });

    expect(button("Sign in with Claude")?.dataset.variant).toBe("primary");
    await press("Use an API account");

    expect(mocks.commands.startAuth).toHaveBeenCalledWith({
      environmentId: "office-mac",
      input: { instanceId: "claudeAgent", methodId: "console" },
    });
  });

  it("shows the signed-in account and signs out after asking", async () => {
    mocks.install = install({ installedVersion: "2.1.335" });
    render({
      provider: provider({
        installed: true,
        auth: { status: "authenticated", email: "counsel@example.com" },
      } as Partial<ServerProvider>),
    });

    expect(container.querySelector('[data-row="Account"]')?.textContent).toContain("Signed in");
    expect(container.querySelector("[data-email]")?.textContent).toBe("counsel@example.com");
    expect(button("Sign in with Claude")).toBeUndefined();

    await press("Sign out");
    expect(mocks.commands.logoutAuth).not.toHaveBeenCalled();
    await act(async () =>
      (mocks.confirm.mock.calls[0]![0] as { onConfirm: () => void }).onConfirm(),
    );

    expect(mocks.commands.logoutAuth).toHaveBeenCalledWith(target);
  });

  it("shows the server's reason when a command is refused", async () => {
    mocks.commands.startAuth!.mockResolvedValue(
      AsyncResult.fail(new Error("Claude is already signing in on this computer.")),
    );
    render({ provider: provider({ installed: true }) });

    await press("Sign in with Claude");

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Claude is already signing in on this computer.",
    );
  });

  it("leaves the runtime to the first account's card, and still reports a download", () => {
    mocks.install = install({
      phase: "downloading",
      operationId: "install-1",
      downloadedBytes: 60_000_000,
    });
    render({ showRuntime: false });

    expect(container.querySelector('[data-row="Runtime"]')).toBeNull();
    expect(button("Cancel installation")).toBeUndefined();
    expect(container.querySelector('[data-row="Account"]')?.textContent).toBe(
      "Downloading 60.0 MB of 240.0 MB.",
    );
    expect(button("Cancel")?.disabled).toBe(false);
  });

  it("offers nothing to tap while Claude is turned off", () => {
    render({ provider: provider({ installed: true, enabled: false }) });

    expect(container.querySelector('[data-row="Account"]')?.textContent).toBe("Turned off");
    expect(button("Sign in with Claude")?.disabled).toBe(true);
  });
});
