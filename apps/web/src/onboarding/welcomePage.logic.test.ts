import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { claudeNeedsSetup, groupWelcomeAgents, setupCardProvider } from "./welcomePage.logic";

function provider(name: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(name.toLowerCase()),
    driver: ProviderDriverKind.make(name.toLowerCase()),
    displayName: name,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-23T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const nameOf = (entry: ServerProvider) => entry.displayName ?? entry.driver;
const names = (entries: ReadonlyArray<ServerProvider>) => entries.map(nameOf);
const allowAll = () => true;

describe("groupWelcomeAgents", () => {
  it("lists agents on the computer by state, then name, and everything else by name", () => {
    const groups = groupWelcomeAgents(
      [
        provider("Zeta", { auth: { status: "unauthenticated" }, status: "error" }),
        provider("Kiro"),
        provider("Pi", { enabled: false, status: "disabled" }),
        provider("Grok", { installed: false, status: "error", auth: { status: "unknown" } }),
        provider("Claude"),
        provider("Cursor", { installed: false, status: "warning", auth: { status: "unknown" } }),
        // Dev servers always have this one ready; it must not count as a set-up agent.
        { ...provider("Replay"), instanceId: ProviderInstanceId.make("devReplay") },
      ],
      undefined,
      nameOf,
      allowAll,
    );

    expect(names(groups.found)).toEqual(["Claude", "Kiro", "Zeta"]);
    // Cursor is still being checked; it stays listed instead of disappearing.
    expect(names(groups.available)).toEqual(["Cursor", "Grok", "Pi", "Replay"]);
    expect(groups.checking).toBe(true);
    expect(groups.readyCount).toBe(2);
  });

  it("puts Claude Code, Codex, and Antigravity first in that order, whatever their state", () => {
    const named = (name: string, driver: string, overrides: Partial<ServerProvider> = {}) =>
      provider(name, { driver: ProviderDriverKind.make(driver), ...overrides });
    const groups = groupWelcomeAgents(
      [
        named("Antigravity", "antigravity", { enabled: false, status: "disabled" }),
        // A second Codex account is listed like any other agent; the default instance leads.
        named("Codex_Work", "codex"),
        named("Codex", "codex", {
          instanceId: ProviderInstanceId.make("codex"),
          installed: false,
          status: "error",
          auth: { status: "unknown" },
        }),
        named("Claude", "claudeAgent", { instanceId: ProviderInstanceId.make("claudeAgent") }),
        provider("Pi"),
      ],
      undefined,
      nameOf,
      allowAll,
    );

    expect(names(groups.firstClass)).toEqual(["Claude", "Codex", "Antigravity"]);
    expect(names(groups.found)).toEqual(["Codex_Work", "Pi"]);
    expect(groups.readyCount).toBe(3);
  });
});

const claudeAgent = (overrides: Partial<ServerProvider> = {}) =>
  provider("Claude", {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    setup: { canAuthenticate: true, canInstall: true },
    ...overrides,
  });
const notInstalled = {
  installed: false,
  status: "error",
  auth: { status: "unknown" },
} satisfies Partial<ServerProvider>;

describe("claudeNeedsSetup", () => {
  it("opens the setup card to install or sign in, and keeps the terminal for an older server", () => {
    const setup = (overrides: Partial<ServerProvider>) =>
      claudeNeedsSetup(claudeAgent(overrides), undefined);

    expect(setup(notInstalled)).toBe(true);
    expect(setup({ auth: { status: "unauthenticated" } })).toBe(true);
    // A program path the person set cannot be downloaded over, but can still be signed in.
    expect(
      setup({
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: false },
      }),
    ).toBe(true);
    expect(setup({})).toBe(false);
    // A server that predates in-app setup reports no `setup`.
    expect(setup({ ...notInstalled, setup: undefined })).toBe(false);
    expect(setup({ auth: { status: "unauthenticated" }, setup: undefined })).toBe(false);
    expect(
      setup({
        auth: { status: "unauthenticated" },
        compatibilityAdvisory: {
          status: "broken",
          message: null,
          recommendedVersion: null,
          recommendedRange: null,
        },
      }),
    ).toBe(false);
    expect(
      claudeNeedsSetup(provider("Codex", { ...notInstalled, setup: claudeAgent().setup }), null),
    ).toBe(false);
  });
});

describe("setupCardProvider", () => {
  it("keeps Claude's card between its install and its sign-in, and closes once it is ready", () => {
    const missing = claudeAgent(notInstalled);
    const card = (current: ServerProvider) =>
      setupCardProvider({
        providers: [current],
        instanceId: missing.instanceId,
        last: null,
        settings: undefined,
      });

    expect(card(missing)).toBe(missing);
    // Installed, with the account not read yet: the sign-in the card starts next must survive.
    const unchecked = claudeAgent({ status: "error", auth: { status: "unknown" } });
    expect(card(unchecked)).toBe(unchecked);
    expect(card(claudeAgent())).toBeNull();
    expect(card(claudeAgent({ ...notInstalled, enabled: false }))).toBeNull();
  });

  it("keeps the card on Codex's last status while a rebuild drops it, and closes once signed in", () => {
    const signedOut = provider("Codex", { auth: { status: "unauthenticated" } });
    const card = (providers: ReadonlyArray<ServerProvider>, last: ServerProvider | null = null) =>
      setupCardProvider({ providers, instanceId: signedOut.instanceId, last, settings: undefined });

    expect(card([signedOut])).toBe(signedOut);
    // The instance is missing for one update while it is rebuilt.
    expect(card([], signedOut)).toBe(signedOut);
    expect(card([], provider("Other"))).toBeNull();
    expect(card([provider("Codex")])).toBeNull();
    expect(
      setupCardProvider({
        providers: [signedOut],
        instanceId: null,
        last: null,
        settings: undefined,
      }),
    ).toBeNull();
  });
});
