import { ProviderInstanceId, type ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { noAiToolAction } from "./noAiTool";

function provider(driver: string, overrides: Record<string, unknown> = {}) {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver,
    enabled: true,
    installed: false,
    status: "error",
    auth: { status: "unknown" },
    models: [{ slug: "default", name: "Default", isCustom: false, capabilities: null }],
    ...overrides,
  };
}

const config = (
  providers: ReadonlyArray<ReturnType<typeof provider>>,
  managedPolicy?: ServerConfig["managedPolicy"],
) => ({ providers, managedPolicy }) as unknown as ServerConfig;

const claude = (overrides: Record<string, unknown> = {}) =>
  provider("claudeAgent", { setup: { canAuthenticate: true, canInstall: true }, ...overrides });

const action = (input: Partial<Parameters<typeof noAiToolAction>[0]>) =>
  noAiToolAction({
    config: config([claude()]),
    connected: true,
    canManageProviders: true,
    ...input,
  });

describe("noAiToolAction", () => {
  it("offers Claude's setup when the computer has no AI tool and can install Claude", () => {
    expect(action({})).toBe("setUpClaude");
  });

  it("offers Claude's sign-in when Claude is installed but signed out", () => {
    expect(
      action({
        config: config([claude({ installed: true, auth: { status: "unauthenticated" } })]),
      }),
    ).toBe("setUpClaude");
  });

  it("opens the AI accounts page when this session may not change the computer's tools", () => {
    expect(action({ canManageProviders: false })).toBe("openAccounts");
  });

  it("opens the AI accounts page when the computer's server cannot set Claude up", () => {
    expect(action({ config: config([provider("claudeAgent"), provider("codex")]) })).toBe(
      "openAccounts",
    );
  });

  it("opens the AI accounts page when the organization's policy leaves Claude out", () => {
    const policy = {
      organization: "Acme",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: ["codex"] } },
    } as unknown as ServerConfig["managedPolicy"];

    expect(action({ config: config([claude(), provider("codex")], policy) })).toBe("openAccounts");
  });

  it("shows nothing once any offered tool can take a message", () => {
    expect(
      action({
        config: config([
          claude(),
          provider("codex", {
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
          }),
        ]),
      }),
    ).toBeNull();
  });

  it("shows nothing while the computer is away or its tools are still being checked", () => {
    expect(action({ connected: false })).toBeNull();
    expect(action({ config: null })).toBeNull();
    expect(action({ config: config([claude({ status: "warning" })]) })).toBeNull();
  });
});
