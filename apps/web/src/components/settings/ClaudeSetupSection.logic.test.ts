import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderInstallState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  claudeCodeField,
  claudeSetupStep,
  claudeSignInPage,
  claudeUpdateVersion,
} from "./ClaudeSetupSection.logic";

const instanceId = ProviderInstanceId.make("claudeAgent");

const provider = (patch: {
  installed?: boolean;
  authenticated?: boolean;
  canInstall?: boolean;
}) => ({
  installed: patch.installed ?? false,
  auth: { status: patch.authenticated ? ("authenticated" as const) : ("unauthenticated" as const) },
  setup: { canAuthenticate: true, canInstall: patch.canInstall ?? true },
});

const installation = (patch: Partial<ProviderInstallState> = {}): ProviderInstallState => ({
  driver: ProviderDriverKind.make("claudeAgent"),
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
  ...patch,
});

const auth = (patch: Partial<ProviderAuthState> = {}): ProviderAuthState => ({
  instanceId,
  phase: "idle",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: null,
  ...patch,
});

describe("claudeSetupStep", () => {
  const step = (input: Partial<Parameters<typeof claudeSetupStep>[0]>) =>
    claudeSetupStep({
      provider: provider({}),
      installation: installation(),
      auth: auth(),
      awaitingSignIn: false,
      ...input,
    });

  it("walks from install to sign-in to ready, and running work outranks the last report", () => {
    expect(step({})).toBe("install");
    expect(step({ installation: installation({ phase: "downloading" }) })).toBe("installing");
    // The download landed, but the provider check has not caught up.
    expect(step({ installation: installation({ installedVersion: "2.1.0" }) })).toBe("signIn");
    expect(step({ provider: provider({ installed: true }) })).toBe("signIn");
    expect(step({ auth: auth({ phase: "waiting" }) })).toBe("signingIn");
    expect(step({ provider: provider({ installed: true, authenticated: true }) })).toBe("ready");
    // An update of a signed-in Claude shows its progress, not Ready.
    expect(
      step({
        provider: provider({ installed: true, authenticated: true }),
        installation: installation({ phase: "extracting" }),
      }),
    ).toBe("installing");
  });

  it("keeps finishing a sign-in this client started until the provider reports the account", () => {
    const succeeded = auth({ phase: "succeeded" });
    const installed = provider({ installed: true });
    expect(step({ provider: installed, auth: succeeded, awaitingSignIn: true })).toBe("signingIn");
    // Another client's finished sign-in must not hold this card.
    expect(step({ provider: installed, auth: succeeded })).toBe("signIn");
  });

  it("offers no download when Claude runs from a program path the person set", () => {
    expect(step({ provider: provider({ canInstall: false }) })).toBe("missingProgram");
    expect(step({ provider: undefined })).toBe("missingProgram");
  });
});

describe("claudeUpdateVersion", () => {
  it("names an update only when the next release differs from the installed one", () => {
    expect(claudeUpdateVersion(null)).toBeNull();
    expect(claudeUpdateVersion(installation({ version: "2.2.0" }))).toBeNull();
    expect(
      claudeUpdateVersion(installation({ version: "2.1.0", installedVersion: "2.1.0" })),
    ).toBeNull();
    expect(claudeUpdateVersion(installation({ version: "2.2.0", installedVersion: "2.1.0" }))).toBe(
      "2.2.0",
    );
  });
});

describe("claudeSignInPage", () => {
  const codeUrl = "https://claude.ai/oauth/authorize?z-code";
  const selfFinishingUrl =
    "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53236%2Fcallback";
  const waiting = auth({
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: codeUrl,
    loopbackAuthorizationUrl: selfFinishingUrl,
  });
  const page = (input: Partial<Parameters<typeof claudeSignInPage>[0]>) =>
    claudeSignInPage({ auth: waiting, local: true, preferCode: false, ...input });

  it("opens the page that finishes by itself only in a browser on Claude's computer", () => {
    expect(page({})).toEqual({
      url: selfFinishingUrl,
      codeUrl,
      byCode: false,
      codeIsOptional: true,
    });
    // The person asked for the code after the browser did not come back.
    expect(page({ preferCode: true })).toMatchObject({
      url: codeUrl,
      byCode: true,
      codeIsOptional: true,
    });
    // Another computer's browser cannot reach Claude's listener.
    expect(page({ local: false })).toMatchObject({
      url: codeUrl,
      byCode: true,
      codeIsOptional: false,
    });
    // A Claude Code that gave no such page, or a server from before this field.
    for (const loopbackAuthorizationUrl of [null, undefined]) {
      const { loopbackAuthorizationUrl: _, ...rest } = waiting;
      const state =
        loopbackAuthorizationUrl === null ? { ...rest, loopbackAuthorizationUrl } : rest;
      expect(page({ auth: state })).toMatchObject({
        url: codeUrl,
        byCode: true,
        codeIsOptional: false,
      });
    }
    expect(page({ auth: auth({ phase: "starting", flowId: "flow-1" }) })).toBeNull();
  });
});

describe("claudeCodeField", () => {
  it("accepts a pasted code only while the server waits for one", () => {
    const interaction = {
      type: "credentials" as const,
      id: "flow-1",
      fields: [{ name: "code", label: "Code", secret: false }],
    };
    expect(claudeCodeField(auth({ phase: "waiting", interaction }))).toBe("code");
    expect(claudeCodeField(auth({ phase: "verifying", interaction }))).toBeNull();
    expect(claudeCodeField(auth({ phase: "waiting" }))).toBeNull();
  });
});
