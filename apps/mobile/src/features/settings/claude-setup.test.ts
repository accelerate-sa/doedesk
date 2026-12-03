import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  claudeCodeField,
  claudeSetupOffered,
  claudeSetupStep,
  claudeSignInUrl,
  claudeUpdateVersion,
  settleProviderInstall,
  waitForQuerySettled,
} from "./claude-setup";

const provider = (overrides: Partial<ServerProvider> = {}) =>
  ({
    installed: false,
    auth: { status: "unknown" },
    setup: { canAuthenticate: true, canInstall: true },
    ...overrides,
  }) as ServerProvider;

const installation = (overrides: Partial<ProviderInstallState> = {}) =>
  ({
    driver: "claudeAgent",
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: "2.1.335",
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  }) as ProviderInstallState;

const auth = (overrides: Partial<ProviderAuthState> = {}) =>
  ({
    instanceId: "claudeAgent",
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    ...overrides,
  }) as ProviderAuthState;

const step = (input: Partial<Parameters<typeof claudeSetupStep>[0]>) =>
  claudeSetupStep({
    provider: provider(),
    installation: installation(),
    auth: auth(),
    awaitingSignIn: false,
    ...input,
  });

describe("claudeSetupStep", () => {
  it("offers the install when Claude is missing and the server can download it", () => {
    expect(step({})).toBe("install");
  });

  it("reports a missing program when the server cannot download Claude", () => {
    expect(
      step({ provider: provider({ setup: { canAuthenticate: true, canInstall: false } }) }),
    ).toBe("missingProgram");
  });

  it("shows a running install over what the provider last reported", () => {
    for (const phase of ["downloading", "extracting", "verifying"] as const) {
      expect(
        step({
          provider: provider({ installed: true, auth: { status: "authenticated" } }),
          installation: installation({ phase, operationId: "install-1" }),
        }),
      ).toBe("installing");
    }
  });

  it("moves to sign-in once the install lands, before the provider is checked again", () => {
    expect(
      step({ installation: installation({ phase: "succeeded", installedVersion: "2.1.335" }) }),
    ).toBe("signIn");
  });

  it("shows a running sign-in, and one that succeeded but is not reported yet", () => {
    for (const phase of ["starting", "waiting", "verifying"] as const) {
      expect(
        step({ provider: provider({ installed: true }), auth: auth({ phase, flowId: "flow-1" }) }),
      ).toBe("signingIn");
    }
    expect(
      step({
        provider: provider({ installed: true }),
        auth: auth({ phase: "succeeded" }),
        awaitingSignIn: true,
      }),
    ).toBe("signingIn");
  });

  it("is ready once the provider reports the account", () => {
    expect(
      step({ provider: provider({ installed: true, auth: { status: "authenticated" } }) }),
    ).toBe("ready");
  });

  it("returns to sign-in after a cancelled or failed flow", () => {
    for (const phase of ["cancelled", "failed"] as const) {
      expect(step({ provider: provider({ installed: true }), auth: auth({ phase }) })).toBe(
        "signIn",
      );
    }
  });
});

describe("claudeSignInUrl", () => {
  const waiting = auth({
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: "https://claude.ai/oauth/authorize?code=true",
    loopbackAuthorizationUrl: "https://claude.ai/oauth/authorize?redirect=localhost",
  });

  // The loopback page returns to a listener on the computer, which a phone's browser cannot reach.
  it("is the page that ends in a code, never the one that returns to the computer", () => {
    expect(claudeSignInUrl(waiting)).toBe("https://claude.ai/oauth/authorize?code=true");
  });

  it("is absent until the sign-in waits on the browser", () => {
    expect(claudeSignInUrl(null)).toBeNull();
    expect(claudeSignInUrl({ ...waiting, phase: "starting" })).toBeNull();
    expect(claudeSignInUrl({ ...waiting, phase: "succeeded" })).toBeNull();
  });
});

describe("claudeCodeField", () => {
  it("is the field the server asks for, so the code goes back under its name", () => {
    expect(
      claudeCodeField(
        auth({
          phase: "waiting",
          flowId: "flow-1",
          interaction: {
            type: "credentials",
            id: "flow-1",
            fields: [{ name: "code", label: "Code from the sign-in page", secret: false }],
          },
        }),
      ),
    ).toBe("code");
  });

  it("is absent when the server asks for no code", () => {
    expect(claudeCodeField(auth({ phase: "waiting", flowId: "flow-1" }))).toBeNull();
    expect(claudeCodeField(auth({ phase: "idle" }))).toBeNull();
  });
});

describe("claudeUpdateVersion", () => {
  it("names the release when the server would fetch a different one", () => {
    expect(
      claudeUpdateVersion(installation({ installedVersion: "2.1.300", version: "2.1.335" })),
    ).toBe("2.1.335");
  });

  it("is absent when Claude is current or not installed by DoeDesk", () => {
    expect(
      claudeUpdateVersion(installation({ installedVersion: "2.1.335", version: "2.1.335" })),
    ).toBeNull();
    expect(claudeUpdateVersion(installation({ installedVersion: null }))).toBeNull();
    expect(claudeUpdateVersion(null)).toBeNull();
  });
});

describe("claudeSetupOffered", () => {
  it("is offered for a Claude the server can install or sign in", () => {
    expect(claudeSetupOffered(provider({ driver: "claudeAgent" } as Partial<ServerProvider>))).toBe(
      true,
    );
  });

  it("is not offered by an older server, or for another tool", () => {
    expect(
      claudeSetupOffered({ driver: "claudeAgent", setup: undefined } as unknown as ServerProvider),
    ).toBe(false);
    expect(claudeSetupOffered(provider({ driver: "codex" } as Partial<ServerProvider>))).toBe(
      false,
    );
  });
});

describe("settleProviderInstall", () => {
  const started = installation({ phase: "downloading", operationId: "install-2" });

  it("waits while the subscription still carries the previous operation", () => {
    expect(
      settleProviderInstall(
        started,
        installation({ phase: "succeeded", operationId: "install-1", installedVersion: "2.1.300" }),
      ),
    ).toBeUndefined();
    expect(settleProviderInstall(started, null)).toBeUndefined();
  });

  it("settles true once this operation installed Claude", () => {
    expect(
      settleProviderInstall(
        started,
        installation({ phase: "succeeded", operationId: "install-2", installedVersion: "2.1.335" }),
      ),
    ).toBe(true);
  });

  it("settles false when this operation failed or was cancelled", () => {
    for (const phase of ["failed", "cancelled"] as const) {
      expect(
        settleProviderInstall(started, installation({ phase, operationId: "install-2" })),
      ).toBe(false);
    }
  });
});

describe("waitForQuerySettled", () => {
  it("resolves with the first settled value and stops listening", async () => {
    const registry = AtomRegistry.make();
    const atom = Atom.make<AsyncResult.AsyncResult<number, never>>(AsyncResult.success(1));
    const settled = waitForQuerySettled({
      registry,
      atom,
      settle: (value) => (value !== null && value >= 3 ? value : undefined),
      signal: new AbortController().signal,
    });

    registry.set(atom, AsyncResult.success(2));
    registry.set(atom, AsyncResult.success(3));
    registry.set(atom, AsyncResult.success(4));

    await expect(settled).resolves.toBe(3);
  });

  it("resolves undefined when the caller stops waiting", async () => {
    const registry = AtomRegistry.make();
    const atom = Atom.make<AsyncResult.AsyncResult<number, never>>(AsyncResult.success(1));
    const controller = new AbortController();
    const settled = waitForQuerySettled({
      registry,
      atom,
      settle: () => undefined,
      signal: controller.signal,
    });

    controller.abort();

    await expect(settled).resolves.toBeUndefined();
  });
});
