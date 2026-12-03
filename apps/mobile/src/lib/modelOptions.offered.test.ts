import { ProviderInstanceId, type ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  aiToolReadiness,
  buildModelOptions,
  isListedProviderDriver,
  listedProviders,
} from "./modelOptions";

function provider(driver: string, overrides: Record<string, unknown> = {}) {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [{ slug: "default", name: "Default", isCustom: false, capabilities: null }],
    ...overrides,
  };
}

const config = (providers: ReadonlyArray<ReturnType<typeof provider>>) =>
  ({ providers }) as unknown as ServerConfig;

describe("the AI tools DoeDesk offers on mobile", () => {
  it("lists Claude, Codex, Gemini and a registry agent, and no other driver", () => {
    expect(
      ["claudeAgent", "codex", "antigravity", "acpRegistry"].map(isListedProviderDriver),
    ).toEqual([true, true, true, true]);
    expect(["cursor", "opencode", "pi", "grok", "muse", "fx"].map(isListedProviderDriver)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("keeps the models of a tool DoeDesk does not offer out of the picker", () => {
    const options = buildModelOptions(
      config([
        provider("claudeAgent"),
        provider("cursor"),
        provider("opencode"),
        provider("codex"),
      ]),
      null,
      undefined,
      null,
    );

    expect(options.map((option) => option.providerDriver)).toEqual(["claudeAgent", "codex"]);
  });

  it("keeps the dev replay agent, which runs on the registry driver", () => {
    const options = buildModelOptions(config([provider("acpRegistry")]), null, undefined, null);

    expect(options.map((option) => option.providerDriver)).toEqual(["acpRegistry"]);
  });
});

describe("listedProviders, the rows of the AI accounts page", () => {
  const providers = ["claudeAgent", "cursor", "codex", "opencode", "antigravity", "pi"].map(
    (driver) => provider(driver),
  );

  it("drops every tool DoeDesk does not offer", () => {
    expect(listedProviders(providers, undefined).map((entry) => entry.driver)).toEqual([
      "claudeAgent",
      "codex",
      "antigravity",
    ]);
  });

  it("also drops an offered tool the organization's policy leaves out", () => {
    const policy = {
      organization: "Acme",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: ["claudeAgent"] } },
    } as unknown as ServerConfig["managedPolicy"];

    expect(listedProviders(providers, policy).map((entry) => entry.driver)).toEqual([
      "claudeAgent",
    ]);
  });
});

describe("aiToolReadiness", () => {
  it("is checking until the computer's config arrives", () => {
    expect(aiToolReadiness(null)).toBe("checking");
  });

  it("is ready when an offered tool can take a message", () => {
    expect(aiToolReadiness(config([provider("claudeAgent")]))).toBe("ready");
  });

  it("is missing when every offered tool is signed out or not installed", () => {
    expect(
      aiToolReadiness(
        config([
          provider("claudeAgent", { installed: false, status: "error" }),
          provider("codex", { auth: { status: "unauthenticated" } }),
        ]),
      ),
    ).toBe("missing");
  });

  it("does not count a ready tool DoeDesk does not offer", () => {
    expect(aiToolReadiness(config([provider("cursor")]))).toBe("missing");
  });

  it("is checking while an offered tool has not been looked for yet", () => {
    expect(
      aiToolReadiness(
        config([
          provider("claudeAgent", {
            installed: false,
            status: "warning",
            auth: { status: "unknown" },
          }),
        ]),
      ),
    ).toBe("checking");
  });
});
